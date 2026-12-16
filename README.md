# Foxyverse VTT

A self-hosted virtual tabletop for the **Foxyverse** ruleset. It runs as one small container, needs no database server and no npm
install, and the rules themselves (stats, formulas, roll types, rules text) are **data you edit inside the app**.

* Real-time shared map with tokens, walls (sight and / or movement), doors, lights and anti-lights, teleport cells, fog of war with exploration memory, darkness and darkvision
* Tabs on the left and chat on the right, both foldable and resizable; any tab, sheet or section can float in its own window; the layout follows each person from one device to another
* Character sheets driven by your formulas, with the full 33-slot equipment system and silhouette; **creatures** (a model sheet whose every token is a numbered copy)
* Dice chat with the Foxyverse roll language, nat 1 / nat max grading, favors and one-click damage/heal application
* Journal and image handouts (shown to chosen players with the GM's eye), synchronized soundboard with groups, tags, YouTube music (downloaded by the server) and YouTube live radios, compendium of items / spells / journal entries / NPCs
* One-file **table backups** and **campaign packs** (ZIP, versioned format)
* Several **tables** (each one is a separate game, like a save file: its own scenes, sheets, chat, rules...), a map library outside tables
* Players pick their player at the table's address, no password; the GM area sits behind your reverse proxy's login (Authelia). English and French interface

Contents: [Install](#install) · [Docker, Dockge and reverse proxies](#docker-dockge-and-reverse-proxies) · [Where your data lives](#where-your-data-lives) ·
[GM access](#gm-access-caddy--authelia) · [Guided tour](#guided-tour) · [Reference](#reference) · [Troubleshooting](#troubleshooting) · [Development](#development)

---

## Install

### Option A: the published image (recommended)

The GitHub workflow in `.github/workflows/docker.yml` runs the tests, builds the image, **starts the container and smoke-tests it**, and only then
publishes `ghcr.io/<your-user>/<repo>:latest` for amd64 and arm64. On your server:

    docker run -d --name foxyverse-vtt --init --restart unless-stopped \
      -p 127.0.0.1:3000:3000 -v foxyverse-data:/data \
      ghcr.io/<your-user>/foxyverse-vtt:latest

(use the repository name in lowercase). If the package is private, make it public in GitHub (Packages, Package settings) or `docker login ghcr.io`.

### Option B: build it yourself

    docker compose up -d --build

### Option C: no Docker

    node server/index.js        # Node 22.13 or newer, nothing to install

Open `http://localhost:3000/admin` to create a table, then share `http://localhost:3000/<table address>` with the players.
Without `ADMIN_SECRET` (see [GM access](#gm-access-caddy--authelia)) `/admin` is open to anyone who can reach the port: fine on your machine, not on the Internet.

---

## Docker, Dockge and reverse proxies

### A ready stack for Dockge (or any compose file)

Caddy reaches the app over a shared Docker network, so **no port is published on the Internet** (the GM area must only be reachable through Caddy and Authelia):

    services:
      foxyverse-vtt:
        image: ghcr.io/<your-user>/foxyverse-vtt:latest
        container_name: foxyverse-vtt
        init: true
        restart: unless-stopped
        volumes:
          - ./data:/data           # see "Where your data lives" (run: mkdir data && chown 1000:1000 data)
        environment:
          TZ: Europe/Zurich
          ADMIN_SECRET: "paste a long random string here"   # openssl rand -hex 32; the same value goes in the Caddyfile
        networks: [default, caddy_net]
    networks:
      caddy_net:
        external: true
        name: <the exact name of Caddy's network>   # docker inspect caddy, or the Networks tab in Dockge

If Caddy is installed on the host rather than in Docker, publish the port on the loopback only: `ports: ["127.0.0.1:3010:3000"]` and use `reverse_proxy 127.0.0.1:3010`.
Inside Docker the app always listens on **3000**; a published port is `host:container`, so only the left number may change.

### GM access (Caddy + Authelia)

The app has no GM accounts. Everything for the GM lives under **`/admin`** (pages) and **`/admin/api`** (its API); players use `/` and `/<table>`.
The lock is your reverse proxy: Caddy asks **Authelia** before letting anyone into `/admin`, and whoever Authelia lets through is a GM (as many as you like).
So that nobody can walk around Caddy, Caddy adds a secret header that the app checks:

    vtt.example.com {
        @gm path /admin /admin/*
        handle @gm {
            forward_auth authelia:9091 {
                uri /api/authz/forward-auth
                copy_headers Remote-User Remote-Groups Remote-Name Remote-Email
            }
            reverse_proxy foxyverse-vtt:3000 {
                header_up X-Admin-Secret "the same value as ADMIN_SECRET"
            }
        }
        handle {
            reverse_proxy foxyverse-vtt:3000 {
                header_up -X-Admin-Secret
            }
        }
    }

**`copy_headers Remote-User`** (in the `forward_auth` block above) matters since 0.6.6: the app reads the `Remote-User` header Authelia gives to name the GM, and
keeps **one page layout per GM** (see [Layout](#4-layout-and-rolling)). Without it, the GMs of a table share one layout. The header is only read behind `/admin`
(where the secret header proves the request came through Caddy); the app never sets a cookie to tell GMs apart.

In Authelia's `configuration.yml`, give the hostname a rule (only `/admin` is ever sent to Authelia):

    access_control:
      rules:
        - domain: vtt.example.com
          policy: one_factor        # or two_factor

`authelia:9091` is the Authelia container on the same Docker network (adapt the name). With a recent Authelia (4.38+) the endpoint is `/api/authz/forward-auth`.
Check it: `https://vtt.example.com/admin` must show the Authelia login, and the app answers *403 GM area: missing or wrong X-Admin-Secret* if you reach `/admin` any other way.
If `ADMIN_SECRET` is empty the app runs in **development mode**: `/admin` is open, the GM home shows a warning and the log says so at startup.

Caddy streams the live-update connection (Server-Sent Events) fine; if updates ever lag, add `flush_interval -1` inside the `reverse_proxy` blocks.
Nginx: set `proxy_buffering off;` for the location. Traefik works with its default settings.

### Updating

Push to GitHub, wait for the green workflow, then in Dockge click **Update** on the stack (or `docker compose pull && docker compose up -d`). The database upgrades itself.
Coming from v1 (one global game with accounts): everything moves into a first table called **`test`** (with your edited rules); the old accounts are removed, so create the player slots again in its *Table* tab.

### Environment variables

| Variable | Default | Meaning |
|---|---|---|
| `PORT`, `HOST` | `3000`, `0.0.0.0` | listen address (inside the container) |
| `DATA_DIR` | `/data` (Docker) | database and uploads |
| `ADMIN_SECRET` | empty | the reverse proxy must send it as `X-Admin-Secret` for every `/admin` request. Empty: development mode, `/admin` open to all |
| `SLOT_GRACE_MS` | `60000` | how long a player slot stays taken after its page closed (reload, network blip) |
| `UPLOAD_MAX_MB` | `25` | map and image upload limit for the GM (players: 5 MB images); the same limits for images from a link |
| `AUDIO_MAX_MB` | `60` | audio upload limit (GM only) |
| `IMPORT_MAX_MB` | `4096` | largest backup or pack file accepted on import |
| `YTDLP_AUTO_INSTALL`, `YTDLP_AUTO_UPDATE` | `1`, `1` | `0`: do not download yt-dlp into `/data/bin` when it is missing / do not run `yt-dlp -U` at start |
| `YTDLP_PATH`, `FFMPEG_PATH` | `/data/bin/yt-dlp`, `ffmpeg` | use another yt-dlp or ffmpeg (e.g. outside Docker) |

---

## Where your data lives

Everything is saved: tables, player slots, character sheets, scenes, walls, tokens, journals, compendium, sounds and **all uploaded images and audio**. It is a SQLite
database (`foxy.db`, plus `-wal` and `-shm` files) and an `uploads/` folder, all inside one directory: `/data` in the container. `bin/` there holds yt-dlp (downloaded and updated by the app).

* With a **named volume** (`foxyverse-data:/data`) Docker stores it in its own area, **not in your stack folder**. Dockge prefixes the stack name, so a stack called `vttest`
  makes `vttest_foxyverse-data`. Find it with `docker volume inspect vttest_foxyverse-data` (the `Mountpoint`, usually `/var/lib/docker/volumes/vttest_foxyverse-data/_data`).
* With a **bind mount** (`./data:/data`) it is a real `data/` folder next to your compose file (in Dockge: `/opt/stacks/<stack>/data`). The container runs as user 1000, so create
  it first: `mkdir data && sudo chown -R 1000:1000 data`. If the app cannot write there it stops and prints this advice.

**Move an existing named volume into the stack folder** (stack named `vttest` here):

    cd /opt/stacks/vttest
    docker compose down                       # or Stop in Dockge: copy while nothing is writing
    mkdir -p data && sudo chown 1000:1000 data
    docker run --rm -v vttest_foxyverse-data:/from -v /opt/stacks/vttest/data:/to debian:bookworm-slim cp -a /from/. /to/
    # edit the compose file: replace "- foxyverse-data:/data" by "- ./data:/data" and delete the "volumes:" block at the bottom
    docker compose up -d

**Backups:** stop the stack and copy the `data` folder (or the volume):

    docker run --rm -v vttest_foxyverse-data:/data -v "$PWD":/backup debian:bookworm-slim tar czf /backup/foxyverse-backup.tgz -C /data .

Avoid network shares (NFS/SMB) for the data folder: SQLite needs proper file locking.

---

## Guided tour

### 1. Tables and players
Open **`/admin`** (the GM home). Create a **table**: a name and an address (`vtt.example.com/<address>`; lowercase letters, digits and `-`; words such as `admin`, `api`, `icons`, `uploads` are reserved).
A **listed** table appears on the players' home page `/`; an unlisted one is only reachable through its link (handy so that one table cannot peek at another of the same campaign).
At the table, **Table** tab, *Players*: add one **player slot** per player (name and colour) and send them the link. A player opens it, answers *Who are you?* by picking their slot, and plays. No password.
A slot is held by one browser at a time; closing the page frees it after **60 seconds** (a reload or a network blip keeps it). *Disconnect* frees it at once (ghost connections), *Switch player* at the bottom lets a player pick again.
The GM home also holds the **map library**: maps prepared outside any table (walls, lights, grid), copied into a table with *Copy to…*. A table scene can be copied back into the library with `⇪` (it joins the table's campaign).
A library map can belong to **one or more campaigns** (*Campaigns* on its line, or in its editor); the library **filters by campaign** (remembered in this browser), and a table's *from the library* list shows the maps of **its campaign first**.

### 2. Build a scene (GM, Table tab)
Create a scene with a map image (PNG, JPEG, WebP or GIF), uploaded or **from a link** (🔗: the server downloads the image and keeps it like an upload, see [Images from a link](#images-from-a-link)).
**Map size:** browsers cannot open very big images (a 27 648 × 19 200 px map fails). A map image is checked **before it is sent**: its size is read from the file itself,
and one over **16 384 px on a side or 268 Mpx** is refused with a message giving the size found (aim for about **8000 px** on the longest side); an image the browser cannot open
is refused too, with its size. The same goes for maps from a link (the server checks and keeps nothing) and for the image inside a `.uvtt` / `.dd2vtt` file.
A scene can have **several background images** (day / night, before / after...): add them under *Background images* in the scene settings, and switch with the selector at the top of the map; it changes for everybody, walls, lights and tokens stay. **No grid** hides the grid lines of a scene; snapping and moves work the same.
**Dungeondraft maps (.dd2vtt):** *Import a Dungeondraft map* (Table tab, under the scenes; and in the map library) takes a `.uvtt`, `.dd2vtt` (Dungeondraft) or `.df2vtt` (DungeonFog) file and makes a new scene
with its image, its grid, its **walls** (tangible and opaque) and its **doors** (closed or open as saved; a closed door blocks movement, sight and light). Lights in the file are not imported.
The scene is named after the field above the button, else after the file. The image counts against `UPLOAD_MAX_MB`.
New scenes and library maps get a **100 px grid** (a Universal VTT import keeps its file's grid). **Rename** a scene in the *Table* tab: its name is the title of the scene's section.
**Freeze** (❄, top of the map): while it is on, players cannot move their tokens (the server refuses, and they see a banner); the GM still moves everything. Set the **grid size** in pixels so it matches your map, and the offset if the grid does not start at the corner.
The dropdown at the top right of the map lets you **prepare any scene** while players keep seeing the active one; *Show to players* switches everybody over, the other GM pages of the table included (since 0.6.4; they used to stay on their scene).
Mouse wheel zooms, right/middle-drag pans, two-finger pinch works on touch screens, the arrows button fits the map.

### 3. Characters and tokens
**Sheets** tab, *New character* (GM only; creating a sheet never changes who speaks in the chat). Click the picture to set a **portrait** (the whole character) and frame its round **token** (drag and zoom; or send a ready-made token): the token is what the map, the chat and the sheet list show; the **whole picture** (the portrait, else the token) is what the open sheet, the compendium's NPCs and the pop-ups show (a hidden picture stays hidden: the server masks it). Fill stats, level and equipment. In *Player rights* at the bottom of the sheet, give each player **Owner**, **Edit**, **View only** or **None** (the sheet is then invisible to them). **Owner** (0.6.4) is *Edit* plus the sheet's **colour**: the ring of its tokens on the map and of its picture in the chat is the owner's colour, or the **GM's** (orange) when the sheet has no owner. One owner per sheet: choosing another one leaves the previous one in *Edit*; an owner who loses *Edit* is no longer the owner. At the first start of 0.6.4, the player who had *Edit* on a sheet became its owner; then **Place token**: the token **follows the mouse** and is put down with a click on the map (on the grid, by the snapping mode); Esc cancels. Nothing appears for players before that click.
The GM's sheet list has three automatic sections: **PCs** (a player can edit the sheet), **NPCs** (the others) and **Creatures** (0.6.6, see below), each line with the sheet's token, its HP (live), `⧉` (open in a window) and `⊕ Token`.
Each section **folds** with a click on its title and **opens alone in a window** with its `⧉` (or a middle click on its title); the tab then leaves it out, and `⇲` puts it back (0.6.6).
The **search box** above it filters every section by name or `@` alias.
**Creatures (0.6.6, GM).** Tick **Creature** in a sheet's header (next to the hiding boxes): the sheet becomes a **model** and moves to the *Creatures* section.
Putting its token down (`⊕ Token`, or linking a token to it in the token's inspector) makes a **copy**: a new sheet copied from the model as it is at that moment, then **independent** (changing the model never changes its copies, and the other way round).
Copies are **numbered** by the server (*Wolf 1*, *Wolf 2*…: one more than the highest number of that model's copies that exist now, so never twice the same number, even when two tokens are put down at once; once every wolf is gone, the next one is *Wolf 1* again), can be renamed like any sheet,
and take the model's **player rights and owner**. Copies are **in no list**: **double-click the token** to open its sheet in a window. They speak, roll, take damage and spend like any sheet (they are in *As* and have an `@` alias).
A copy lives **as long as its token**: deleting the token (alone, with a selection, or with its scene; or linking the token to another sheet) **deletes the copy**, and deleting the copy's sheet deletes its token; past chat messages **keep its name** (and its picture; a hidden name stays `???` for players).
**Ctrl+Z** after deleting such a token brings back the token *and* its copy (same name, number, state and rights). **Copying and pasting** a copy's token makes a **new copy** (the next number) with the **state of the copied one**, not the model's.
A copy's sheet says which model it comes from and has **⇪ Save as a creature sheet**: a **new model** made from the copy as it is now (the original model is untouched), under a proposed name (*Wolf (2)* when *Wolf* is taken) the GM can change.
A copy can never be ticked *Creature* itself. Players never make copies (only the GM puts tokens down; the server checks it). Every sheet that existed before 0.6.6 stays a PC or an NPC.
**Hiding an NPC (GM):** two boxes in the sheet's header, *Hide the name from players* and *Hide the picture from players*. Players then see `???` and a default picture (`public/icons/unknown.svg`, square; it keeps its proportions everywhere, the map tokens included, like any picture: a token's image is cropped to its middle square, never stretched) everywhere: token, chat (the past messages too), compendium, pop-ups, and the sheet itself if they may view it. The server does it when it sends each piece of data to a player, from the sheet's id; chat messages never store a sheet's name, so ticking the box later also covers the history. A player who has the *Edit* right on the sheet is not concerned. Backups keep the real names.
Any sheet you can at least see opens in its **own window** with `⧉` (several at once, read-only when you can only view it); double-click a window's title to fold it.
**Double-click a token** to open what it stands for **in its own window** (0.6.5; it used to open the *Sheets* tab): a sheet's token, the sheet (read-only when you can only view it; a player only gets the sheets they may see, so a double click on any other token does nothing); a journal entry's token, the entry. A single click only selects. Players move the tokens of the sheets they can edit. Tokens snap to the grid; a **small token** (size 0.5) snaps to **half cells** (four fit in a cell, like the *Half cell* mode of the drawing tools). Hold **Alt** when you let go of a token to put it down anywhere.
**Moving a token:** while you drag it, nothing is sent; on release the move goes to the server **once**, with the way the token went (going round a wall corner is fine:
the server checks every segment of the way against tangible walls and closed doors, and one blocked segment refuses the whole move). On release the token goes back
to where it started; once the move is accepted, **every page, yours included**, shows it running **along that way** (at a **constant speed**, the table's: *Table settings*, **Token speed**, in cells a second, 2.5 by default, 0.5 to 60;
an animation never lasts longer than 12 cells at that speed). Arrow keys send one move per key press, one after the other (each starts where the previous one ends; a key held down queues
a couple of steps). If a wall stops an arrow-key move and the token stands on a **teleport cell**, one of its ghosts that can make that move makes it (as when you drag a ghost).
**Step by step:** start the move with **Ctrl** held (**⌘** on a Mac) and click each waypoint (Alt: off the grid): the way shows as a dashed line with its length in cells
(a diagonal step counts as one cell), red where a wall blocks it. **Double-click** or **Enter** sends it, **Backspace** or a **right click** removes the last point (a right-button drag still moves the map), **Esc** cancels. A way that comes back to where it started is a move like any other (checked, shown on every page, and it reveals what is seen along it).
**Token size:** each sheet sets the size of its tokens (*Token size*, in cells, in its header); a token put down from the sheet takes it.
Select a token (GM) to edit its name, size, linked character, **HP bar** (who sees the bar under it: **GM only**, the default, which also lets players who can see the sheet see it; or **Everyone**: the server then sends that token's HP to every player, and to nobody else otherwise), **vision** (cells, 100 by default, 0 = no vision), **light**, its **state**, whether it **shares its sight with all players**, colour, image, or hide it.
A token whose sheet is at 0 HP or less turns **black and white** (50 % opacity) for everyone and **sees nothing**; the state can force *dead* or *alive*.
The sheet's **Darkvision** box lets its tokens see without light (see [Fog, vision and darkness](#fog-vision-and-darkness)). The GM also sets each sheet's **`@` alias** there (see below).
The free text at the bottom of the sheet is the **Background** (the data keeps its old key `notes`). The **Stats** section holds the **roll modifier** field (with its own label); next to it, two rows of buttons: **bonus** `−1 −3 −5 −10` (dark green: the roll-under d20 gets easier) and **malus** `+1 +3 +5 +10` (dark red). **One button at a time**: a click picks it (replacing the previous one), a click on the picked one turns it off. The field adds to the picked button (`−3` and `+1` roll `−2`). **After a roll** both go back to zero.
The **bio fields** are the system's (race, class, element and level by default): the GM adds, renames and deletes them in the *System* tab (*Bio fields*). See [System editor](#system-editor).
**🔒 Stats padlock:** a padlock at the top right of the *Stats* section keeps base values, passives and the *Movement +* bonus (the speed roll's) from being changed by mistake: they are **locked by default** (older sheets too), a click on 🔒 unlocks them (🔓), another click locks them again; kept with the sheet. Rolling works either way.
**Bed:** the bed button left of *HP / Mana / Favors* puts **HP and mana back to their maximum** (one already above it is left as it is; favors and temporary HP are not touched). The chat says *Gwen regained 12 HP and 5 mana and is now at full*, with **↶ Undo**, which puts back **exactly** the HP and mana from before the rest (even if they changed since), once. The GM can use it on any sheet, a player on the sheets they may edit (the server checks both the bed and its undo). The icon is a placeholder: replace `public/icons/bed.svg` (same name, square).
**Passives** take **half points** (`.5`: two trainings make a point); a stat's total is rounded down, so a single `.5` does not count yet.
**Manual mode (GM):** a box next to *HP / Mana / Favors*, per sheet, unlocks typing max HP, max mana, max favors, actions and both defenses by hand (empty = the formula). A value **without a sign replaces** the formula; **`+X` or `-X`** (or a formula starting with `+` / `−`, e.g. `+lvl`) is **added to** what the formula gives, and the result shows next to the field (`-X` is always relative). Only the GM can turn it on or change it.
**Actions** are **never fewer than 1**, whatever the formula and the manual mode give (`-10` on 2 actions gives 1). The sheet's old *Actions +* field (`bonact`) is gone since 0.6.4: the GM adds actions with the manual mode's `+X`. At the first start of 0.6.4, a sheet whose bonus was not 0 got `+bonus` on its actions, added to the relative value already there (`+1` and a bonus of 2 give `+3`; a typed value without a sign stays as it is, the bonus never counted there); a sheet whose manual mode was off has it turned on for that, and the values it kept while off are cleared (they were not in use). Under the *Speed* button there is only the movement bonus left: *Movement + [ ]*.

### 4. Layout and rolling
Tabs and panels sit on the **left**, the map in the middle, the **chat on the right**. Tabs never scroll (two rows for the GM). Each side can stay open or fold away
(the `«` button at the bottom of the tabs, the `»` at the top of the chat). The folded **chat** is a thin strip that opens on hover or when typing. The folded **left side** is a strip of the tabs' icons:
**a click on an icon opens that tab in a window** (a tab opened another way, e.g. a double click on a token, opens in a window too); the side unfolds only with the **»** button at the top of the strip, never on hover.
**Drag the inner edge** of either side to make it wider or narrower; a **double click on that edge** puts the default width back (0.6.6: the left side's edge vanished as soon as a tab was drawn, so only the chat could be resized; fixed). While the chat is folded, each new message shows alone as a **bubble** for 5 seconds; hovering a bubble opens the whole chat, **clicking** it pins the chat again. Pinning the chat again keeps where it was scrolled (at the bottom if it was there).
The `⧉` button on the active tab **pops it out** into a window you can drag (by its title) and resize (bottom-right corner); `⇲` puts it back. **Double-click the title** to fold a window to its title bar (just as wide as its title) and back. A folded window unfolds to the size it had, even after being moved or after the browser window changed size. Menus (the **+** of a sheet's spells and items, the slot picker), dialogs and messages always show above the windows, a sheet in a window works like the sheet in its tab. Windows come back where they were after a reload.
**Middle click** (0.6.6): on anything that opens in a window (a tab, a tab's icon on the folded strip, a sheet in a list, a section's title, a journal entry in the journal or the compendium) it opens it in its window, like its `⧉`.
**Your layout follows you (0.6.6).** The widths and folding of both sides, the open windows and their places, the folded sections of the sheet list and the folded groups of the compendium are kept **by the server, per table and per person**:
a player has one layout per **player slot** (the slot picked at the table: on another device, picking the same slot brings the same layout); the GM has one layout **per GM** when the reverse proxy passes Authelia's
`Remote-User` header (see [GM access](#gm-access-caddy--authelia)), else **one layout shared by the table's GMs**. The first time a table has no layout on the server for you, the one of your browser is taken, then the server's counts.
A player can only read and write their own (the server takes the slot from the player's cookie, never from the request). The layout is the same on every screen size (a phone gets the PC's widths and windows, kept inside its screen); preferences such as the chat's text size, its sounds or the language stay in each browser.

Shift+Enter makes a new line in the chat. Each message shows the speaker's token (about 48 px, ringed with the colour of the sheet's **owner**, or the GM's for a sheet without one; with no sheet, the sender's colour; the ring lies exactly over the edge of the framed picture, inside it) next to the name, and the player's name after the
character's: `Gwen (Sam)` (nothing for the GM). Messages in a row from the same person as the same character do not repeat the token. The *As* selector chooses who speaks.
In the chat header, **A− / A+** change the size of the chat's text and cards, **🕑** shows or hides the **time of each message** (the day too when it is not today; always at the top right of the card, left of the GM's ×), **🔔 / 🔕** turns the sound played for every new message from someone else on or off, and the small slider next to it sets the **notification volume**, apart from the music's (all remembered
in this browser). **History:** the chat opens on the last 100 messages; **scrolling up** loads older ones by pages, down to the very first (nothing is ever deleted but by the GM). The GM's **⇩** downloads the **whole history** as `.json`, with the real names (like the table backup; players cannot). Several messages in a row each get their ding, one after the other (browsers only allow sound once the page has been clicked or typed in). *Sam is typing…* shows under the messages while someone types (one event when they start, one when they stop or send).
Casting a spell from a sheet puts the **spell's effect** under the result of its roll card, success or failure, with its roll buttons; past 5 lines it is cut, and **See more** shows it all.
**Cancel a cast** (0.6.5): the card of a cast has **⊘ Cancel the cast** for whoever cast it and for the GM. After a confirmation, the cost the spell took (mana, HP, as it was really taken) goes **back to the sheet that paid it**; the card stays in the chat, struck through and marked *cancelled*, and so does the line *Gwen uses Fire…*. Once only: the server keeps on the card which sheet paid and how much, and refuses a second cancellation (and anyone else). If the roll of a cast fails (a bad formula), nothing is spent any more.
**GM narration:** each sheet has an **`@` alias** (its name without spaces, e.g. `GwenDoline`; a number is added if two sheets would share it; only the GM sees and edits it; `mj` and `gm` are reserved).
Type `@` for the list (typing part of a name finds it too): `@GwenDoline Hello` makes Gwen speak, `@mj The door creaks` narrates in italics, the speaker stays until the next `@`, and the whole text is one message. Text **before the first `@`** is said by the sheet chosen in *As*; when the GM speaks as themselves, it is the GM's **narration**, as if it began with `@mj` (0.6.4). A message that is only `@Someone` (who speaks, nothing said) is not sent.
Type in the chat or click buttons on the sheet. `/int`, `/str +2` (a stat check: d20 roll-under with a modifier), `/pdmg 2d6+str`, `/pdmg 10 2d4|label`, `/gm /pdmg 1d8` (GM-only). Long rolls wrap onto several lines.
The card shows each die, the total, the formula with **the value of each variable** (`1d20 + str (14)`), and the grade. A button with a label shows the label **and** the type of roll (*Coup d'épée — Dégâts physiques*). A **rerolled** card shows **every earlier result**, struck through and small, one line per reroll (oldest first) between the formula and the result (cards rerolled before 0.6.2 show what they kept: the first result, and for a single roll the earlier totals).
**GM:** an NPC's name **struck through** in the chat and the pop-ups means it is hidden from players, a small **Ø** on its picture that the picture is (0.6.4; it was a crossed eye, which broke the line; players never see either). Select tokens on the map and press **Apply** on a damage / heal / mana card: the GM on any token,
a player on the tokens of sheets they can edit (the server refuses the others). The result reads *took 25 damage (20−5 + 15−5)*: armor comes off **each roll** separately.
Next to *Apply*, one compact line: **×** a multiplier (1 by default; suggestions 0 immune, 0.5 resistant, 1 normal, 2 weak spot) and, for damage a defense reduces, **ignores defenses** (no DP / DM). Each hit is **multiplied first, rounded up**, then the defense comes off (never below 0): *took 6 (21×0.5=11−5 + 3×0.5=2−2)*. Heals and mana are multiplied the same way. Anyone may use them, on the tokens they may apply to (the server checks).
An application can be repeated, and each one has its own `↶` undo (players: on their own sheets). **Roll buttons roll for the selected token** (0.6.5): a roll button in a description, a spell's or weapon's buttons, the journal, the rules or the chat rolls with the stats of the **token selected on the map** (the first selected token that has a sheet), when you may edit its sheet; the server checks it again. A player who selected someone else's token gets a message (deselect it to roll as usual). With no token selected, nothing changes: the sheet the button is on, else who speaks in *As*. The sheet's own buttons (stats, *Cast*, speed) always roll as that sheet.
**Reroll** costs a favor: your own roll, its character's (GM included; a GM roll with no character is free). You can also **spend a favor on someone else's roll** (or, for a player, on a roll with no character): the favor comes from the sheet of the **token you selected**, if you may edit it (the GM: any token, since 0.6.4; it used to be always the rolling character's); otherwise a clear message and **nothing is spent** (the server checks). The GM also has **Reroll (free)**, which costs nothing (players cannot use it). **↶ Undo the reroll** (GM, 0.6.5) takes back the last reroll of a card: its result goes back to the one before, the favor it cost goes back to the sheet that paid it (whoever that was), and its rows leave the statistics; each click goes one reroll further back, down to the first roll. A reroll whose damage / heal was applied must have its applications undone first (the server refuses otherwise). Cards rerolled before 0.6.5 cannot be undone (the server did not keep what they were). **Reset favors** (GM, top of the *Sheets* tab, with a confirmation) puts every PC's and NPC's favors back to their maximum.
**Roll statistics** (*Roll stats* tab): every roll result is recorded by the server when it is rolled (a roll later deleted from the chat still counts; kept with the table and in its backup; at the first start of 0.6.1 the rolls already in the chats were counted once). Filters by **dates, player, sheet and type of roll**, and (0.6.5) **With rerolls** or **First rolls only**: a reroll is a roll of its own that counts for **whoever rerolled** (when X rerolls Y's roll, it is X's roll; the sheet stays the roll's). It shows the number of rolls, the average, rerolls, the **first die's results** (a chart per kind of die, with its average and the expected one), for **stat checks** the rates of success, failure, critical success and critical failure, and (0.6.5) a **Per character** table (a click on a line keeps only that sheet).
**Players** have the tab too since 0.6.5, for **stat checks only**: the stat checks of the **PCs** and of the **sheets they may see** (*Edit* or *View only*), never one whispered to the GM, never a sheet whose name is hidden from them; their sheet list only shows the sheets they may see (another player's PC they cannot see counts in the totals, without its name). The **server** filters the rows before counting, so no total, average or list holds anything else. Rolls recorded before 0.6.5 whose message was deleted are kept from players (the server cannot tell whether they were whispered).

**Talents** are pills with a tier shown as it acts on the d20 (T0 -0, T1 -1, T2 -3, T3 -5, T4 -10) and a description that unfolds. A **ticked** talent applies to every stat check (T2 takes 3 off the d20, an easier roll-under); ticked talents add up; damage and other rolls are untouched. A spell's description can be saved (locked) and unlocked; once locked (or on a view-only sheet) it shows **formatted** ([Markdown](#text-formatting): headings, lists, bold, italic) with its `[pdmg 2d30 | physique]`-style buttons, and a click rolls in the chat as that sheet. Each spell has its own **roll buttons** (0.6.5), written in edit mode in the *Buttons* field with the **🎲 roll button** maker (like a weapon's *Damage*): they always show on the line **right under the spell's name**, before its description, and roll in the chat as that sheet. Each spell names the **stat it is cast with** (a list of the system's stats; it replaced the old *armed* box in 0.6.3: armed spells got the system's armed stat, Focus by default, the others its unarmed stat, Intelligence by default; a new spell takes the *New spells' stat* of the System tab). *Cast* rolls that stat, and the chat says it (*Gwen uses Feu (1 mana) [Focus]*; *Gwen utilise…* in French). A spell's **cost**, its **resource** (mana or HP), its **stat** and its **continuous** box are shown but can only be changed in edit mode (**✎ Edit**), like the description. While editing, the description field has the editor's **🎲 roll button** tool above it (and nothing else of the toolbar); an empty locked description shows a small *✎ click to write* invitation.
**Order and deleting:** spells, items and talents move by **drag and drop** of the small handle (☰) at the start of their line (mouse or finger; items within their section); the order is saved with the sheet. Since 0.6.5 the row follows the finger or the pointer and **the other rows move aside** (animated) to open the place where it will land (it used to be an orange line). Deleting a talent, a spell or an item always asks first; an item's **×** is always on its line (0.6.5), not only while editing it.

### 5. Equipment
Each item says where it can be worn with a **slot expression**, and is placed with the slot picker or by clicking the silhouette. See [Equipment slots](#equipment-slots).
The **+** of a section opens a small window: **New**, or pick an entry of that category **from the compendium** (with a search box).
Items are **locked** (read-only) by default, like spell descriptions: **✎ Edit** unlocks their fields (stat bonuses included), **🔒 Save** locks them again. Quantity and slot stay usable while locked. A new item starts unlocked. Locked, an item's description shows formatted with its roll buttons; while editing, its field has the **🎲 roll button** tool.
The **currency** reads **PO, PA, PC** (gold, silver, copper).
A **weapon** has a **Damage** line of roll buttons, e.g. `[pdmg 2d30 | physical][mdmg 2d30 | magical]` (the text after `|` is the label): closed, the weapon shows the buttons, which roll in the chat like any other. While editing, the field has the **🎲 roll button** maker (0.6.5).
**Magazine and ammunition** (0.6.5): tick *Magazine* on a weapon (while editing it) and set the magazine (rounds in it / its size) and the **ammunition** left outside it. The weapon then shows `▮ 4 / 6 · Ammo 12` with **➹ Fire** (one round out of the magazine; an empty magazine refuses with *The magazine is empty: reload*) and **⟳ Reload** (the magazine takes what it lacks from the ammunition, as far as it goes). Fire and Reload are done by the **server** for the GM and the players who may edit the sheet; the magazine never holds more than its size. The values are saved with the sheet, so they are in backups, packs and the compendium.

### 6. Walls, doors, lights, teleports and fog (GM)
Turn on **Fog** (and **Darkness** for a dark map). Draw walls with the tools at the bottom left of the map (see [Map tools](#map-tools)). Players only see what their tokens can see.

### 7. Notes, journal, sound, compendium
**Notes** tab (everyone), two parts: **My notes**, private (only you; kept by the server for your player slot, so they follow you to another device; the GM's are shared by the GMs of the table)
and **Shared notes**, one text for the whole table and the GM, that anybody edits. Saving the shared notes checks that nobody saved them since you started: if somebody did, you choose
**Merge** (both versions are put together line by line; a passage changed on both sides keeps both, theirs first, and you read it again before saving) or **Reload** (theirs). Nothing is ever
overwritten without asking. Both parts are in the table backup.

**The text editor** (Background of a sheet, notes, journal entries): the text shows formatted, with clickable roll buttons; **✎ Edit** opens the raw text with a toolbar, **🔒 Save** saves
and shows it formatted again. Every text starts **locked**, an empty one too: it shows a small *✎ click to write* invitation that opens it. Toolbar: **bold** (Ctrl+B), *italic* (Ctrl+I), underlined (Ctrl+U), heading, bullet list, numbered list, and 🎲 a
**roll button** (pick the type among the system's, a formula, a label; it shows a preview and inserts `[pdmg 2d6 | label]`), and 🖼 an **image**: *Upload an image* or *From a link* (the server downloads it), PNG, JPEG, WebP or GIF with the usual limits (5 MB for players);
it goes in at the caret on a line of its own as `![name](/uploads/….png)` and shows in the text (a click shows it big). Players can put images in **their notes and the shared notes** (and their sheets' Background). Enter in a list continues it (numbered: the next number),
Enter on an empty item ends the list, Ctrl+Enter saves. See [Text formatting](#text-formatting).

*Journal* (GM only): write notes and handouts (the text in place with the editor; *Settings* for the title, picture, visibility, campaign, **token size** and, since 0.6.6, what is **hidden from players**: the name, the picture and / or the text).
**Hiding an entry (0.6.6):** like an NPC, players then see `???`, the default picture, and no text (*Description hidden by the GM*), everywhere: the compendium, the eye's pop-up, its pin on the map. The **server** masks it in everything it sends to a player; the GM sees the real title **struck through** and a line saying what is hidden; backups and packs keep the real texts and the boxes.
**On the map:** *Pin on the map* (in the entry) puts it on the scene being viewed as a **📌 pin** or a **⊕ token** (its picture, its token size); it follows the pointer until a click. Since 0.6.5 a pin **is a token**: a click selects it (with the others: rectangle, lasso, Shift; the *Journal entries* box of *Select…* says whether pins are picked), a **double click opens the entry** in a window, the GM drags it (alone or with the selection, arrow keys too), copies and pastes it (Ctrl+C / Ctrl+V), deletes it (Delete, undo with Ctrl+Z), and its inspector sets its look (pin or token), its size, **Hidden** (players do not get it at all) and **Front / Back** (above or under the other tokens). Its title and picture follow the entry; its title shows while the pointer is on it. **Players only get the pins of entries they may read** (the server filters them; a change of visibility updates their map) and never move or delete one (the server refuses), and under the fog they see one only where they see it. At the first start of 0.6.5 the pins of every scene became such tokens, above the other tokens (a pin icon is now centred on its spot). Deleting an entry takes its pins off. Each entry belongs to the table (or to no table, from the global compendium) and optionally to a campaign. Players read the entries they may see in their **compendium** (*Journal* group).
The **eye** button (journal entries, NPCs) pops an entry open, or an NPC's portrait and name, for the players you tick (or *Everyone*), and for the GM too if you tick *GM*; they close it themselves and nothing is kept after a reload, unless you also tick *make it visible in the compendium*. Only the chosen pages receive it.
Pop-ups are **windows like the others**: they do not block the page, move by their title, resize from the bottom-right corner up to the height of the screen (0.6.4; they stopped at 620 px), fold to their title with a double click on it, and close with ×.
*Sound*: upload audio or paste a **YouTube link** (a video is downloaded, a live stream becomes a radio: see [Sound](#sound)), and start sounds for everyone at once. Sort them in **groups** and **sub-groups**, add **tags**, search and sort them.
*Compendium*: every item and spell named on a sheet enters the table's compendium by itself. **+ New item** (0.6.6) opens a window with the item itself, **without a type**: it is saved only once its type (weapon, armor…) is chosen, and closing the window creates nothing (the server refuses an item without a type).
An entry's editor has the same three **hide from players** boxes as the journal (name, picture, description; compendium items and spells have no picture of their own). Players see the entries on the sheets they can see, plus the ones you tick `👁`,
and the NPCs you list (name and picture only). A **player character** (a sheet some player can edit) is never in the NPC lists; since 0.6.4 players have a **PCs** group with the player characters they may see under the sheets' rules (*Edit* or *View only*, plus the ones you list; hidden names and pictures masked by the server; a click opens the sheet when they may see it): by default a player sees only their own; the *Global* view shows such sheets in their own *PCs* group. The *Global* view shows every table and the entries outside tables, with filters on tables and campaigns; *Add to this table* makes a copy.
A selector next to the search sorts the entries **A → Z**, **Z → A**, or by creation date (**newest** or **oldest** first; remembered in this browser). A journal entry opens in its **own window**;
a player who clicks an NPC sees the same pop-up as the GM's eye (picture and name, hidden ones as `???`).
Every group (each item category, spells, journal, NPCs) **folds** with a click on its title; groups start folded; a search opens them all. The **Equipment** block (the item categories) folds **at once** with a click on its title (it starts open), and its **⊟ / ⊞** folds or opens every category (0.6.6).
Each top group (*Equipment*, *Spells*, *Journal*, *PCs*, *NPCs*) **opens alone in a window** with its `⧉` or a middle click on its title (0.6.6). Folded groups are part of [your layout](#4-layout-and-rolling).

### 8. Campaigns and saved systems (GM home)
A **campaign** ties tables of one story together: pick it in a table's *Table settings* (or when creating a table); what the table creates carries it, which the global compendium can filter on.
A table's rules can be **saved** under a name (*System* tab, *System library*) and applied to another table after a **preview of the differences**. A campaign can have a **linked system**:
new tables of the campaign start with it, and choosing the campaign for an existing table offers to apply it.

### 9. Backups and campaign packs (GM home)
**⇩ Back up** on a table downloads one `.zip` with everything: rules, scenes (walls, lights, teleports, revealed areas), tokens, sheets and player rights, chat, journal, compendium, sounds, player slots, campaign references and every uploaded file.
**⇧ Restore a table…** makes a **new** table from such a file (`-2` / `(2)` added when the address or the name is taken); every link between sheets, tokens, scenes and players is kept. Exploration memories are not part of a backup.
**⇩ Pack** on a campaign makes a **campaign pack**: tick what goes in among what the campaign holds (items, spells, sheets, maps, journal entries, sounds, and its linked system). In a table, *Table* tab, **⇧ Import a pack…** copies all of it into that table, tagged with the campaign; tick *Also apply its system* to replace the table's rules with the pack's (otherwise it only goes to the system library). A pack never holds chat or players.
See [Backups and packs](#backups-and-packs) for the file format.

### 10. Make the rules yours
**System** tab (GM): edit stats, derived formulas, roll types, knowledge tiers and the rules text of **this table** (each table has its own copy); changes apply to its sheets instantly. Export / import the whole system as a JSON file.

---

## Reference

### Roles and permissions
| | GM | Player |
|---|---|---|
| Tables, player slots, scenes, walls, lights, journal, sound, compendium, system, backups and packs | yes | no |
| Create / delete characters | yes | no |
| See a character | all | the ones they have *Edit* or *View only* on |
| Edit a character, roll and speak as it | all | *Edit* only |
| Move tokens | all, through any wall, even frozen | tokens of characters they can edit; not through tangible walls or closed doors; not while the GM froze them |
| Freeze, token order, copy / paste tokens (journal pins too), scene images | yes | no |
| Creatures: mark a model, put down copies, save a copy as a model | yes | no (a copy's sheet: the rights the model gave them) |
| Layout kept by the server | one per GM (`Remote-User`), else shared by the GMs | their own slot's only |
| Gallery of the images already sent (table and campaign) | yes | no |
| Hide a journal or compendium entry's name, picture, text | yes | never see what is hidden |
| Ping, images from a link | yes | yes (images up to 5 MB) |
| Open / close doors | all | unlocked doors of the active scene |
| Upload | images, maps, audio | images up to 5 MB |
| Reroll a roll | own roll: its character's favor (free without one); any other roll: the selected token's sheet; or **Reroll (free)** | costs a favor: their own roll's character, or (any other roll) the sheet of the token they selected, if they can edit it |
| Ruler | yes | yes |
| Roll statistics | all rolls | stat checks of the PCs and of the sheets they may see (filtered by the server) |
| Chat download (.json), reset favors, undo a reroll | yes | no |
| Cancel a spell's cast (its cost back, once) | any cast | their own casts |
| Fire / reload a weapon's magazine | any sheet | sheets they can edit |
| Roll with the selected token's sheet (roll buttons) | any token | tokens of sheets they can edit |
| Manual mode of a sheet, place tokens, the eye | yes | no |
| Bed (HP and mana to the maximum) and its undo | any sheet | sheets they can edit |
| Images in texts | everywhere | their notes, the shared notes, Background of the sheets they can edit (5 MB) |
| Journal | the tab | entries shown to them, in the compendium or the eye's pop-up |
| Apply / undo damage, heals, mana (with a multiplier, ignoring defenses) | any token | tokens of characters they can edit |
| `@` aliases | see and edit | never see them |

### Rolls
`/type [count] formula|label`. A type is a stat id or alias (`con str int per soc agi foc` and French names), a roll type (`pdmg mdmg tdmg heal theal mana roll`, aliases `dgtp dgtm dgtb soin`...) or a quick roll (`speed`).
A leading number is a repeat count: `/pdmg 10 2d4`. A **quick roll** (`speed`...) given a formula without dice takes it as a **modifier** added to its own formula (`/speed +2` rolls `1d6 + agi%5 + bonspe+2`; the sheet's modifier does the same); a formula with dice replaces it (`/speed 2d6`). Clicking `[str +2|label]` in a journal, rules text or chat runs the same command.

*Stat checks:* if the formula has no dice, `1d20` is put in front (`+2` becomes `1d20+2`). Success when the total is **at most** the stat. The first die decides the grade: rolling its **minimum** raises the grade one step,
rolling its **maximum** lowers it (so nat 1 on a failure is a success, nat 1 on a success is a critical success, nat max on a success is a failure, on a failure a critical failure). Comparisons (`1d20 < 10`, `1d20 > 15`) grade the same way, reversed for `>`.

*Formula language:* `XdY` (X and Y can be expressions), `+ - * ^ ( )`, `/` divide rounding to nearest, `\` divide rounding down, `%` divide rounding **up** (not modulo), `<` means at most and `>` at least, `expr !< n` / `!> n` clamp the total,
`min() max() floor() ceil() round() abs()`. Variables: every stat and derived value with its aliases, plus `lvl bonspe pdef mdef curhp temhp curmp curfav`. Unknown names are 0, except `bonact` (removed in 0.6.4): a formula that still uses it fails with a message saying so. A `d` right after a number, a name or `)` is the dice
operator (`2dcon`, `lvld6`), so you can also write `d6` for one die.

### Defenses and damage
Only **equipped** items count (including items placed in *Other*). `DP` reduces each physical hit, `DM` each magical hit, true damage ignores both. Temporary HP goes first. At 0 mana spells cost HP.

### Equipment slots
33 slots: `weapon1-3`, `hat`, `face`, `pendant1-3`, `torso`, `rshoulder lshoulder`, `rarm larm`, `rwrist lwrist`, ten finger slots (`rthumb rindex rmiddle rring rpinky`, `lthumb ...`), `belt`, `rleg lleg`, `rankle lankle`, `rfoot lfoot`, and **`other`**
(carried but not in a slot: a magical tattoo, still gives its bonuses). One item per slot; the picker greys out occupied choices.

An item's **Usable slots** field is an expression (English or French names; accents and case ignored). Any item may use any slot, whatever its category: a **weapon can take armor slots** (a shield-sword: `[weapons] | larm`).

| Syntax | Meaning |
|---|---|
| `hat` / `chapeau` | that slot |
| `[weapons]` | one of the three weapon slots (default for weapons) |
| `a \| b` or `a or b` | either |
| `a + b`, `a & b`, `a and b` | both at once (a two-handed weapon: `weapon1 + weapon2`) |
| `[fingers]*2` | any two slots of the group; `[weapons]*all` takes the whole group |
| `[upper] - (rwrist \| lwrist)` | the group without these slots |
| `( ... )` | grouping |

Groups: `weapons head necklace upper shoulders arms wrists fingers rfingers lfingers lower legs ankles feet fullrarm fulllarm fullrleg fulllleg`
(French: `armes tete collier haut epaules bras poignets doigts doigtsd doigtsg bas jambes chevilles pieds`). The field shows how many choices an expression gives, or what is wrong with it.
On the silhouette: hover a slot for its name and item, click an equipped slot to open its item, click an empty slot for a list of items that can go there.

### Map tools
| Tool | How it works |
|---|---|
| Select | **drag on the empty map**: selection rectangle; **Shift+click**: add / remove; **Shift+drag**: free-hand lasso (adds). Boxes in *Select…* choose what is picked (tokens, walls, doors, lights, TP cells, revealed areas, journal pins; all ticked). Drag any part of a selection to **move it all** (on the grid; Alt: free); **Delete** removes it, **Ctrl+Z** undoes. Single items: double-click a token for its sheet or a pin for its journal entry, in a window (0.6.5), the inspector (right of the map) sets up a wall, door, light or TP cell. **Several walls** selected: the inspector shows their boxes (door, tangible, opaque, open, locked); a box whose walls differ shows **mixed**, and a click applies it to all of them (open / locked to the doors, tangible / opaque to the plain walls). Arrow keys / WASD (ZQSD on a French keyboard) move the selected tokens one cell. **Ctrl+C / Ctrl+V** (⌘ on a Mac) copy the selected tokens and paste them under the pointer, with all their settings and the link to their sheet (not while typing in a field): the group keeps **exactly** its layout, and the token nearest its centre lands on the cell under the pointer (on the grid, by the snapping mode); **Ctrl+Alt+V** pastes it freely, its centre under the pointer. In the token's inspector, **Front / Back** puts it above or under the other tokens (kept; the same order on every page: a player's own token is no longer drawn above the others). On **stacked tokens**, a click takes the first one from the top that you control (0.6.4), even under one you do not. **Alt+click** (or a finger held still on a touch screen) **pings**: rings in your colour, for everybody, for a moment (players can ping too). Pan with right/middle drag |
| Wall | one tool with a sub-menu: the **shape** (line: click points, right-click or Esc finishes; curve: start, end, bend; rectangle and circle: drag) and three boxes (tangible and opaque are ticked by default): **tangible** (blocks players' movement, not the GM's), **opaque** (blocks sight and light), **door** (a line only: each door is one segment, its icon sits in its middle; anyone clicks it to open or close; closed: blocks everything, open: nothing; *Locked* in the inspector: only the GM). With *door* ticked, clicking an existing door opens or closes it |
| Edit | drag a node: every wall attached to it follows; click a segment to add a node there; two nodes merge only when you let go on top of another |
| Light | click to place a light (a small GM-only icon); with Select, drag it, and resize it with the handle on its circle (steps of half a cell); tokens can also carry light |
| Anti-light | like a light, but removes light under its area. It beats every light, unless *Players' light wins* is ticked: then the lights carried by players' tokens still shine |
| TP cell | click a cell to place a teleport cell; cells of the same **group** are linked (2 or more; group set in the inspector; a new cell joins the picked cell's group) |
| Reveal | three ways to reveal an area permanently: **rectangle** (drag), **lasso** (draw free hand), **polygon** (click each corner; double-click or click the first corner to close) |
| Erase | click a wall, light, TP cell or revealed area to delete it |
| Ruler (everyone) | the button under *fit* (players have it too): **drag** to measure in cells (a diagonal step counts one cell, like moves), or **click** to lay steps then double-click / right click / Esc to end (Alt: off the cell centres). The others see it **live in your colour**; it is sent about 10 times a second at most (the server drops a flood), each page has one ruler (a new one replaces it), it vanishes on the others' pages a few seconds after its last news (let go off the map, tab closed, connection lost), and nothing is stored |

Every wall has two independent properties, **blocks movement** and **blocks sight and light**; the tool's boxes set them for new walls, the inspector changes them afterwards. The tools are icons (square SVGs in `public/icons/tool_*.svg`, replaceable under the same name); hover one for its name.
**Teleport cells:** a token standing on a TP cell shows as a see-through **ghost** on every linked cell. The ghost gives the vision seen from there, and the player can **click the ghost** (the token jumps there; a ghost stays on the cell it left) or **drag it** (or Ctrl/⌘ for a step-by-step move): the token teleports to that cell and keeps moving (the server checks that it starts from a linked cell, and checks the way's walls from there). Ghosts are never saved, they follow the token.

**Snapping** (selector appears with the drawing tools): *Grid* (cell corners), *Half cell*, *Free*. Hold **Shift or Alt** to place freely for one click, ignoring both the grid and magnetism to existing corners.
Wall ends are magnetic by default so corners close cleanly. **Undo** with the button or Ctrl+Z (60 steps, per scene).

### Fog, vision and darkness
* **Light (L):** every placed light and every token's `light`, stopped by walls that block light, minus anti-lights. A scene that is not dark is all light.
* **Vision (V):** what the viewing tokens see, each within its `vision` radius (cells; **0 = no vision**, 100 by default) and stopped by walls that block sight. Lights do not extend vision, and vision does not light anything.
* **What a player sees:** in a dark scene, **V ∩ L**; in a lit scene, V. A token with **darkvision** (sheet toggle) sees its whole V without light, but what lies outside L is shown in **black and white**.
* **Whose eyes:** the player's tokens in *Edit* (alive). Tokens they can only *View* count too when the scene has **Shared vision** (box next to *Darkness*), or automatically while the player has no living token in *Edit* on the scene.
  A token with **Shares its sight** gives its vision to everyone (the GM's override). Dead tokens see nothing. A player always sees their own tokens, even in the dark (not the map around them). A token a player sees **only in part** (the rest behind a wall or in the dark) shows only that part, cut to what is seen. A token a player does not see at all never changes the pointer and takes no click.
* **Moving reveals nothing until the server accepts it:** during a drag (free or step by step) a player's vision stays where the token started, and the token being moved
  gives no vision. Once the move is accepted, the token runs along its way and the vision is **always computed from where the token is drawn**, so both move together;
  everything seen on the way goes into the exploration memory. Moves that come faster than the animation (keys held down) queue up: the token may lag a little
  (while moves wait behind the one running, it runs 3 times faster, at a constant pace, until the last one; one move alone always runs at the table's speed), the vision never lags behind it.
  A refused move reveals nothing. The GM is not concerned. Ghosts standing on TP cells still give their vision; a ghost being dragged gives none.
* **Exploration memory** (*Table* tab, scene section, on by default): places a player has seen stay **dimmed** instead of going black again, without the tokens; places seen only through darkvision stay black and white.
  It is kept on the server per player and per scene (it survives a reload and follows the player to another device). *Reset exploration…* clears it for one player or everyone.
* **Player view** (GM, next to the Fog switch): shows exactly what players see, with a selector: *All players*, one player (with that player's exploration memory), or the *Selected token* (handy to test with a GM-owned character).
  If no token gives sight, a red notice explains why the map is black.
* Fog is enforced in the browser: the full map image is delivered to every player (as in other virtual tabletops), so do not rely on it to hide secrets from a determined player who reads the network traffic.

### Images from a link
Next to an upload, **🔗** takes the link of an image (a map, a portrait, a token, a journal picture, an image in a text): the **server** downloads it and keeps it as an uploaded file, so it never breaks when the link
goes away and it is part of the backups. The same checks as an upload apply: PNG, JPEG, WebP or GIF (checked by the content, not the name), the same size limits. To protect your network, the server
refuses links to **local and private addresses** (localhost, 127.x, 10.x, 192.168.x, 172.16-31.x, link-local, IPv6 local...), checks every address a name points to (and every redirect, 3 at
most) and only uses the usual web ports (80, 443, 8080, 8443). `ALLOW_PRIVATE_FETCH=1` lifts the address rule: only for the automated tests.

### The GM's gallery
Next to every **upload** and **🔗** of the GM at a table (a sheet's picture, a token's image, a journal entry's picture, a scene's map and its background images, a new scene, and the editor's 🖼 image tool), **🖼 Gallery** (0.6.6)
lists the images **already sent in this table or in its campaign** (its other tables, the library maps, sheets, journal entries and compendium entries of the campaign), never another campaign's; a click picks one, so it is not sent twice.
The search looks in each image's names: the **file's name** when it was sent (uploads from 0.6.6 on, and the last part of a link) and **where it is used** (a sheet, a token, a scene, a journal entry, the alt text of an image in a text).
The server builds the list (GM only). Not in the map library (outside any table).

### Text formatting
One small Markdown renderer is shared by the chat, the journal, notes and sheet texts (Background, spell and item descriptions, the compendium, a spell's effect on its roll card) (it never lets raw HTML through):

| You type | You get |
|---|---|
| `# Title`, `## Title`, `### Title` | headings (lines) |
| `- item` | bullet list |
| `1. item` | numbered list (it keeps its first number) |
| `**bold**`, `*italic*` | **bold**, *italic* |
| `***both***` | ***bold and italic*** (also `**bold *and italic***`) |
| `__underlined__` | underlined. **A Foxyverse convention**: in standard Markdown `__x__` means bold |
| `[pdmg 2d6 \| label]` | a roll button |
| `![name](/uploads/….png)` alone on a line | an image (only files uploaded to this server, see [the text editor](#7-notes-journal-sound-compendium); any other address stays text) |

Formulas are never formatted: the inside of a roll button, a chat command (`/pdmg 2*3`), and a `*` stuck to a letter or a digit on its outer side (`2*3`, `[fingers]*2`) stay as typed.
The chat shows the inline marks (bold, italic, underlined, buttons); headings and lists are for the longer texts.

### Journal and handouts
Text with the [formatting](#text-formatting) above, `[str +2|label]` roll buttons, an optional image. Visible to the GM only, everyone (the compendium's `👁` box), or chosen players. The journal tab is the GM's; players read entries in their compendium, or in the eye's pop-up.

### Sound
Upload MP3, OGG, WAV, M4A, FLAC or WebM. Sounds start for every connected client in sync (late joiners jump to the right position). A sound's **▶** becomes **⏸** while it plays (a real **pause**: ▶ *Resume* goes on from there, for everybody; *Stop* starts it over next time), a radio's becomes **⏹**; it comes back to ▶ once stopped or ended. Loop and volume per sound; each person has a volume slider and mute.
Browsers block sound until the page has been clicked once, so an *Enable sound* button appears when needed.
**YouTube** (the server does it all with **yt-dlp** and **ffmpeg**; players never reach YouTube, no ads, no "embedding forbidden"). Paste a link (watch, youtu.be, shorts, live, music...);
the server looks at it first:
* **A video** is downloaded, **audio only**, converted to M4A, and becomes an **ordinary sound** (in sync, loop, volume, groups, tags, backups), named after the video. The Sound tab shows the
  download's progress, and a clear message when it fails (too long for `AUDIO_MAX_MB`, private, removed...). The sound remembers the link it came from (**YT** badge).
* **A live stream** becomes a **radio** (**● Radio** badge): nothing is downloaded. While the GM plays it, the server runs **one ffmpeg per radio** (whatever the number of listeners), which
  relays it as continuous MP3 at `/api/t/<table>/radio/<id>`; every page listens with a plain audio player (own volume and mute, no position to sync). YouTube's stream addresses
  **expire** after a few hours: when ffmpeg stops or the stream breaks, the server asks yt-dlp for a fresh address and starts again by itself (2 s, then up to a minute between tries).
  ffmpeg stops when the GM stops the radio, or 15 s after the last page stopped listening. Expect **a few seconds of delay** on radios.
* **yt-dlp** breaks now and then when YouTube changes something. It is **not in the image**: on its first start the server downloads the official standalone build into `/data/bin`, and
  updates it (`yt-dlp -U`) at every start. The Sound tab shows its **version** and an **Update yt-dlp** button: no need to rebuild the image. If YouTube sounds stop working, press it first.
  ffmpeg is in the image. Without network access at start, YouTube is unavailable until the button succeeds.
* Sounds added through the former embedded player (before version 0.5) show **⤓ YouTube**: one click downloads them once and they play again (same name, group and tags).
Limits: YouTube may refuse some videos (age, region, private); radios lag a few seconds; everything depends on yt-dlp keeping up with YouTube (update it with the button).
**Organising:** each sound has a **group** and a **sub-group** (two levels; sounds without a group are in *No group*) and free **tags** (▾ on a sound). The search looks in names, groups and tags; sort by name or by date added.

### Compendium
* **Per table:** items (by category) and spells, plus an NPC list. An item or spell named on a sheet creates an *auto* entry (matched by kind and name, case-insensitive) that follows the last saved sheet until the GM edits it,
  and disappears when no sheet carries it any more (unless it is visible). The GM edits entries in place and creates new ones; talents stay on sheets.
* **Players** see an entry if it is on a sheet they can edit or view, or if the GM ticked it visible. NPCs listed by the GM show their name and picture only, never the sheet.
* **Journal** group: the entries players may see (with the same `👁` box for the GM), and the **eye** on journal entries and NPCs.
* Groups fold (folded by default, the Equipment block open); each top group opens in its own window (0.6.6).
* **Hidden entries (0.6.6):** name, picture and / or text hidden from players (masked by the server, see [the journal](#7-notes-journal-sound-compendium)). A new item needs its type before it is saved.
* **Global (GM):** all tables and entries outside any table (journal entries too), filtered by table and campaign. *Add to this table* copies an entry (or an NPC sheet); the copy remembers its original,
  and if that original lives outside tables and changes later, the copy shows **↻ Update**.

### Backups and packs
A backup or a pack is one ordinary ZIP file (any archive tool opens it):

| Entry | Content |
|---|---|
| `manifest.json` | `{ "format": "foxyverse-vtt", "formatVersion": 2, "kind": "table" or "pack", "name", "created", "appVersion" }` |
| `data.json` | the content: rules, slots, scenes, tokens, sheets with their rights, the **whole** chat, journal, compendium, sounds, notes and campaign references (a backup); the ticked items, spells, sheets, maps, journal entries, sounds and optional system (a pack) |
| `files/<sha256>.<ext>` | every uploaded file the data points to |

Files are written and read **as streams** (a big map or sound is never held whole in memory), with no extra dependency. `formatVersion` goes up when the content changes in a way an older server cannot read:
a file made by a **newer** version is refused with a message asking to update the server; a file that is not an archive, is damaged (checksums) or holds a file that does not match its name is refused too, and nothing is created.
0.6.6 adds no new format: sheets carry `creature: true` (a model) or `copy: true` with `templateId`, `copyNo` and `copyBase` (a creature's copy; its token links to it as any token does), journal and compendium entries carry `hide: { name, image, body }`;
a **pack**'s table scenes now carry their `tokens` whose sheet is in the pack (a creature's copy: when its **model** is ticked; the copies come along as sheets, never listed in the pack's choices) and those with no sheet; tokens whose sheet is not ticked stay out. Older files have none of these (every sheet a PC or an NPC, nothing hidden, maps without tokens), and an older server ignores them.
0.6.5 adds no new format: journal pins are tokens on the server, but archives still keep them as each scene's `pins` list (with their `hidden` and `z` since 0.6.5), as 0.6.4 did, so an older server reads them; weapons carry `ammo` (`{ on, mag, magMax, total }`) and spells `buttons` in the sheets' data; roll statistics carry `whisper` and `attempt` (older files: from their message, else kept from players).
0.6.4 adds no new format either: a backup carries the table's **token speed** (`table.moveSpeed`) and each sheet's **owner** (`actors[].owner`, a slot id); older files take the speed of their rules (2.5 when it was the old default 6, as the migration does), the slot with *Edit* as owner, and their sheets' `bonact` becomes a manual `+X`. An older file whose rules still use `bonact` in an edited formula imports as it is (its sheets show the error).
0.6.2 adds no new format: the order of spells, items and talents is the order of the sheet's data, the stats padlock is a field of the sheet (missing in older files: locked), images in notes and texts are uploaded files like the others (in the archive under `files/`), and a rest and its undo are chat messages (in backups, not packs). A 0.6.1 server reads these files (it shows a rest as an empty line).
**Format 2** (0.6.1) adds the library maps of the table's campaign (put back in the library when missing), journal pins, token sizes (sheets and journal entries), HP bar settings, bio fields and the **roll statistics**; packs can carry the campaign's library maps and the pins of the journal entries they hold. Format 1 files still import (their roll statistics are rebuilt from their chat). Roll statistics are play data, like the chat: they are in table backups, not in packs.
Campaigns are matched **by name** (created when missing). A pack's compendium copies remember their original when it exists on this server. Limits: an archive stays under 4 GB (no ZIP64); `IMPORT_MAX_MB` caps imports.

### System editor
Forms for stats (id, label, aliases), character creation values (see below), derived formulas (with a live result against the selected character), quick rolls, roll types, knowledge tiers and rules text, plus a raw JSON view.
**Character creation**: the starting stat, the **points at level 1** (`startPoints`), the starting maximum, and the **points gained at each level** (`levelPoints`, a formula where `lvl` is the level reached, no dice): from level 2 on, what it gives is added to the total each level. `lvl - 1` (the default, and the rule before 0.6.3) gives +1 at level 2, +2 at 3… (30, 31, 33, 36…); `3` gives 3 points a level. A table under the field shows the gain and the total at levels 1 to 20 while you type; the sheet's *Points: spent / total* follows. Also the **New spells' stat** (`spells.defaultStat`).
The **token speed** is not part of the rules since 0.6.4: it is a table setting (*Table* tab, *Table settings*). At the first start of 0.6.4 a table whose rules had a speed other than 6 (the old default) kept it; the others got 2.5. An imported system or backup that still has `moveSpeed` in its rules imports the same way.
**Bio fields**: the list of the sheets' bio fields (`bio: [{ id }]` in the JSON) and their names in French and English (`labels.bio.<field>.{fr,en}`): add, rename, delete. **level** feeds the formulas (`lvl`): it can be renamed, never deleted; a field used in one of the system's formulas cannot be deleted either (the message says where). Sheets keep the value of a deleted field in their data (not shown), so it comes back with the field.
The derived values `maxhp`, `maxmp`, `maxfav` and `act` are required. Names are letters and underscores only. Defaults: max HP `con*(lvl+1)`, max mana `((int+foc)*3+lvl^2)/4`, favors `(lvl+1)%3`, actions `max(1, lvl\5 + agi\10)` (0.6.4: the minimum of 1 is on the whole total; level 3 and agility 25 give 2), and the number of actions never goes under 1.
The earlier defaults, `max(1, lvl\5 + agi\10) + bonact` (before 0.6.0) and `max(1, lvl\5) + agi\10 + bonact` (0.6.0 to 0.6.3), become the new one at the first start of 0.6.4 in every table and saved system where it was **still exactly** one of them, and in imported systems, backups and packs (an edited formula is never touched; the log names each table, and the tables whose formulas still use `bonact`: their sheets show the error until the formula is edited, and the System tab refuses to save it).
**Save** sends the forms, or the **raw JSON** if you typed in it. Sheets in **manual mode** with a typed value are listed above the derived values: there the typed value wins over the formula. A draft you did not touch follows the rules when they change elsewhere.

---

## Troubleshooting

| Symptom | Cause and fix |
|---|---|
| `port is already allocated` | another container uses the host port: change the left number of `ports` |
| Caddy cannot reach the app | use container port 3000 on a shared Docker network, or the host IP with the published port (see above) |
| `403 GM area: missing or wrong X-Admin-Secret` | the request did not come through Caddy, or the `header_up X-Admin-Secret` value differs from `ADMIN_SECRET` |
| A player's slot says *already playing* | someone holds it, or the page closed less than 60 s ago; the GM can press *Disconnect* in the Table tab |
| Container exits, log says it cannot write to the data folder | bind mount owned by root: `sudo chown -R 1000:1000 <folder>` or use a named volume |
| `denied` / `unauthorized` when pulling the image | the GitHub package is private: make it public or `docker login ghcr.io` |
| Map is completely black in player view | no token gives sight: link a token to a player's character, tick *Shares its sight*, or choose *Selected token*; check the token's `vision` is not 0 and it is not dead |
| Dark scene is black for players | add a light, give the token `light`, or tick *Darkvision* on its sheet |
| A player sees through another character's token | they have *View only* on it and either the scene has *Shared vision*, or none of their own *Edit* tokens on the scene is alive |
| A player cannot move their token somewhere | a tangible wall or a closed door is in the way (the GM can pass) |
| No sound | click anywhere on the page (browser autoplay rule) or press *Enable sound*; check the mute switch |
| A YouTube link fails, or a radio stays silent | press **Update yt-dlp** in the Sound tab (YouTube changed something); the error under the link says why; `docker logs` shows the radio's retries |
| Shared notes written twice (`A B A B`) | a bug before 0.6.0: a page that had opened the notes while they were empty saved them "merged" with themselves. Fixed; at the first start of 0.6.0 the server keeps one copy of every note that is **only** the same block (2+ lines) said N times, once, and logs how many (`Notes repaired ...`). Notes that only *may* be doubled (copies plus more text, one line said twice) are listed in the log (`check them by hand`) and left as they are: edit them in the Notes tab |
| Cannot find my data | see [Where your data lives](#where-your-data-lives) |

---

## Development

    node --test test/*.test.js        # engine, rules, vision geometry, server API, access, migration (no dependencies needed)
    node scripts/smoke.mjs http://localhost:3000    # end-to-end check of a running server (SMOKE_ADMIN_SECRET=... if it has one)
    ./scripts/docker-smoke.sh          # build the image, run it, check stop time and persistence

    server/engine.js    formula language       server/rules.js   system validation, rolls, equipment, damage
    server/index.js     HTTP, live updates, API   server/db.js   SQLite schema and migrations
    server/ytdlp.js     YouTube: yt-dlp, downloads, radios   server/netguard.js   images from a link (no local addresses)
    public/             the client (vanilla JS, no build step); the pure modules vision.js, walls.js, tp.js, slots.js, textedit.js,
                        format.js, layout.js (also the layout kept by the server), ruler.js, ammo.js (a weapon's magazine) and creatures.js (models, copies,
                        their numbers) are shared with the server and the tests; dragsort.js: drag and drop of a sheet's rows
    server/rollstats.js roll statistics (pure)
    public/icons/       your icon set (door.svg, light.svg, antilight.svg, tp.svg and bed.svg are placeholders: replace them, same names, square)
    system/             the default Foxyverse system

Credits: the slot grammar, dice rules and icons come from the Foxyverse Owlbear plugin by the same author.
