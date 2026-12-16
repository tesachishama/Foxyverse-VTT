// Small shared helpers for the client. No framework, no build step.
import { imageLine } from './textedit.js';

/** Hyperscript: h('div', {class:'x', onclick}, child, [children]). Text is always inserted as text (no innerHTML). */
export function h(tag, props = {}, ...kids) {
  const el = document.createElement(tag);
  const late = {};
  for (const [k, v] of Object.entries(props || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'value' || k === 'checked' || k === 'selected') late[k] = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids.flat(9)) {
    if (kid == null || kid === false) continue;
    el.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
  }
  Object.assign(el, late); // value must be set after <option> children exist
  return el;
}
export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

// Each open page has its own id: realtime events carry it back ("by") so a page can skip the echo of its own changes.
export const CLIENT_ID = Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
// Where table calls go: /api/t/<slug> for a player, /admin/api/t/<slug> for the GM, /admin/api/library for the map library.
let apiBase = '/api', uploadUrl = '/api/upload';
export function setApiBase(base, upload = base + '/upload') { apiBase = base; uploadUrl = upload; }
export const eventsUrl = () => `${apiBase}/events?c=${CLIENT_ID}`;
/** Call an absolute URL. Errors carry the HTTP status (401: pick a player first, 404: no such table). */
export async function request(method, url, body) {
  const res = await fetch(url, { method, headers: { 'X-Client': CLIENT_ID, ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(data.error || res.statusText), { status: res.status, data });
  return data;
}
export const api = (method, path, body) => request(method, apiBase + path, body);
export async function upload(file) {
  // the file's name (0.6.6): the GM's gallery finds an image by it
  const res = await fetch(uploadUrl, { method: 'POST', headers: { 'Content-Type': file.type, 'X-Client': CLIENT_ID, ...(file.name ? { 'X-File-Name': encodeURIComponent(file.name).slice(0, 300) } : {}) }, body: file });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || res.statusText);
  return data.url;
}
export function toast(msg, bad = true) {
  const el = h('div', { class: 'toast' + (bad ? ' bad' : '') }, msg);
  document.body.append(el);
  setTimeout(() => el.remove(), 4000);
}
/**
 * In-page replacement for confirm() / prompt() (some browsers and embedded views block native dialogs, and the buttons then did nothing).
 * ask(message) -> Promise<boolean>; ask(message, { input: 'default' }) -> Promise<string | null>.
 */
export function ask(message, { input } = {}) {
  return new Promise((resolve) => {
    const field = input !== undefined && h('input', { type: 'text', value: input, class: 'grow' });
    const done = (v) => { wrap.remove(); document.removeEventListener('keydown', key, true); resolve(v); };
    const ok = () => done(field ? field.value : true), no = () => done(field ? null : false);
    const key = (e) => { if (e.key === 'Escape') { e.stopPropagation(); no(); } else if (e.key === 'Enter') { e.preventDefault(); ok(); } };
    const wrap = h('div', { class: 'modal ask', onclick: (e) => { if (e.target === e.currentTarget) no(); } },
      h('div', { class: 'modal-card' }, h('p', {}, message), field,
        h('div', { class: 'line' }, h('button', { class: 'primary', onclick: ok }, t('okBtn')), h('button', { onclick: no }, t('cancel')))));
    document.body.append(wrap);
    document.addEventListener('keydown', key, true);
    (field || wrap.querySelector('button.primary')).focus();
  });
}
/** A choice between a few buttons: choose(message, [[value, label], ...]) -> Promise<value | null> (null: Escape or a click outside). */
export function choose(message, options) {
  return new Promise((resolve) => {
    const done = (v) => { wrap.remove(); document.removeEventListener('keydown', key, true); resolve(v); };
    const key = (e) => { if (e.key === 'Escape') { e.stopPropagation(); done(null); } };
    const wrap = h('div', { class: 'modal ask', onclick: (e) => { if (e.target === e.currentTarget) done(null); } },
      h('div', { class: 'modal-card' }, h('p', {}, message),
        h('div', { class: 'line' }, options.map(([v, label], i) => h('button', { class: i === 0 ? 'primary' : '', onclick: () => done(v) }, label)))));
    document.body.append(wrap);
    document.addEventListener('keydown', key, true);
    wrap.querySelector('button.primary')?.focus();
  });
}
export const debounce =(fn, ms) => { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; };

// ------------------------------------------------------------------ i18n
const DICT = {
  fr: {
    // 0.6.5 (pass 6B)
    rollNotYourToken: "Le token sélectionné n'est pas à vous : vous ne pouvez pas lancer avec sa fiche (désélectionnez-le pour lancer comme d'habitude).",
    castCancelled: "annulé", cancelCast: "Annuler le lancement", cancelCastHint: "Rend le coût du sort (PM ou PV) à la fiche qui l'a payé ; le jet reste, barré", cancelCastConfirm: "Annuler ce lancement et rendre son coût ?",
    undoReroll: "Annuler la relance", undoRerollHint: "Revient au résultat d'avant la dernière relance et rend la faveur à la fiche qui l'a payée (un clic par relance)",
    statsAllChecks: "Tous les tests", statsWithRerolls: "Avec les relances", statsFirstOnly: "Premiers jets seulement",
    statsPlayerHint: "Vous voyez les tests de stat des PJ et des fiches que vous pouvez voir.", statsByActor: "Par personnage", statsSheet: "Fiche", statsPickSheet: "Clic : ne garder que cette fiche",
    magEmpty: "Chargeur vide : rechargez.", magFull: "Le chargeur est déjà plein.", noAmmo: "Plus de munitions.",
    ammoOn: "Chargeur", ammoHint: "Cette arme a un chargeur et des munitions", ammoMag: "Chargeur", ammoMagMax: "Taille du chargeur", ammoTotal: "Munitions",
    ammoFire: "Tir", ammoFireHint: "Retire une balle du chargeur", ammoReload: "Recharger", ammoReloadHint: "Remplit le chargeur avec les munitions restantes",
    spellButtons: "Boutons",
    rollStats: "Stats des jets", rollStatsHint: "Statistiques des jets de la table, enregistrés à chaque jet (un jet supprimé du chat compte toujours). Une relance compte pour qui l'a faite.", statsFrom: "Du", statsTo: "au", statsAllPlayers: "Tous les joueurs", statsAllSheets: "Toutes les fiches", statsAllTypes: "Tous les types", statsClear: "Effacer les filtres", statsCount: "Jets", statsAverage: "Moyenne", statsRerolls: "Relances", statsChecks: "Tests de stat", statsFirstDie: "Premier dé", statsExpected: "attendu", statsTooMany: "Trop de faces pour un graphique",
    passiveHint: "Passif, en demi-points (deux entraînements = un point) ; le total est arrondi à l'inférieur",
    bioExists: "Ce champ existe déjà", bioLevelLocked: "Le niveau sert dans les formules (lvl) : il peut être renommé, pas supprimé",
    resetFavors: "Réinitialiser les faveurs", resetFavorsHint: "Remet les faveurs de tous les PJ et PNJ de la table à leur maximum", confirmResetFavors: "Remettre les faveurs de tous les PJ et PNJ de la table à leur maximum ?", favorsReset: "Faveurs remises au maximum ({n} fiches)",
    favorFromTokenHint: "La faveur est prise sur la fiche du token sélectionné (une fiche que tu peux modifier)", favorNeedsToken: "Sélectionne d'abord un de tes tokens : sa fiche paie la faveur. Rien n'a été dépensé.", favorOneToken: "Sélectionne un seul token pour payer la faveur. Rien n'a été dépensé.", favorNotYours: "Ce token n'est pas à toi : la faveur doit venir d'une fiche que tu peux modifier. Rien n'a été dépensé.", favorNone: "{name} n'a plus de faveur. Rien n'a été dépensé.",
    multHint: "Multiplicateur : chaque coup multiplié (arrondi au supérieur), puis la défense retranchée. 0 immunisé, 0.5 résistant, 1 normal, 2 point faible", ignoreDef: "ignore les défenses", ignoreDefHint: "Sans réduction par la DP / DM", badMult: "Multiplicateur invalide (un nombre ≥ 0, ex. 0.5)", multImmune: "immunisé", multResist: "résistant", multNormal: "normal", multWeak: "point faible",
    modBonusHint: "Bonus (le d20 est sous la stat : −3 rend le test plus facile). Un seul bouton à la fois ; recliquer l'éteint.", modMalusHint: "Malus (+3 rend le test plus difficile). Un seul bouton à la fois ; recliquer l'éteint.", modFreeHint: "Modificateur libre, ajouté au bouton choisi ; remis à zéro après le jet",
    pause: "Pause", resume: "Reprendre",
    dingVolume: "Volume des notifications (à part de la musique)",
    nameHidden: "Nom masqué aux joueurs", imageHidden: "Image masquée aux joueurs",
    originalRoll: "Résultat d'avant une relance",
    bubblePin: "Clic : réépingler le chat",
    chatTimeHint: "Afficher l'heure des messages",
    olderMessages: "↑ Messages plus anciens", chatStart: "— début de la discussion —", chatExportHint: "Télécharger tout l'historique du chat (.json, avec les vrais noms)",
    hpBar: "Barre de vie", hpBarGm: "MJ seul", hpBarAll: "Tout le monde", hpBarHint: "Qui voit la barre de vie sous le token. « MJ seul » : le MJ et les joueurs qui peuvent voir la fiche.",
    tokenSize: "Taille du token", tokenSizeHint: "Taille (en cases) du token quand on le pose sur la carte",
    sel_pins: "Entrées de journal", pinOnMap: "Épingler sur la carte", pinStyle: "Forme", pinPin: "Épingle", pinToken: "Token", pinHint: "Clic sur la carte : poser l'entrée (Échap : annuler). Les joueurs ne la voient que s'ils peuvent lire l'entrée.", pinTitle: "Entrée de journal", openEntry: "Ouvrir", noScene: "Aucune scène affichée",
    toolRuler: "Règle", rulerHint: "glisser pour mesurer en cases, clic : étape, double-clic / clic droit / Échap : finir ; les autres la voient",
    wallsCount: "{n} murs", mixed: "mixte",
    mapFilter: "Campagne :", allCampaigns: "Toutes les campagnes", otherMaps: "Autres cartes",
    renameScene: "Renommer la scène",
    name: 'Nom', logout: 'Changer de joueur',
    tables: 'Tables', chooseTable: 'Choisis ta table', noTables: "Aucune table publique pour l'instant. Demande le lien à ton MJ.",
    pickPlayer: 'Qui es-tu ?', taken: 'déjà en jeu', you: 'toi', noSlots: "Le MJ n'a pas encore créé de joueur à cette table.", tableNotFound: "Il n'y a pas de table à cette adresse.",
    kicked: "Le MJ t'a déconnecté.", tableGone: 'Cette table a été supprimée.', allTables: 'Toutes les tables',
    gmHome: 'Accueil MJ', newTable: 'Nouvelle table', tableName: 'Nom de la table', tableAddress: 'Adresse', listed: "Listée (visible sur la page d'accueil)", unlisted: 'non listée', listedShort: 'listée',
    openTable: 'Ouvrir', online: 'en ligne', playersShort: 'joueurs', confirmTable: "Tape l'adresse de la table pour la supprimer avec tout son contenu :",
    devMode: 'Mode dev : ADMIN_SECRET est vide, donc /admin est ouvert à tous ceux qui atteignent le serveur. Voir le README.',
    addPlayer: 'Ajouter un joueur', kick: 'Déconnecter', playerLink: 'Lien pour les joueurs', copyLink: 'Copier', copied: 'Copié',
    perms: 'Droits des joueurs', permOwner: 'Propriétaire', permEdit: 'Édition', permView: 'Vue seule', permNone: 'Aucun', viewOnly: 'Vue seule : tu ne peux pas modifier cette fiche.',
    mapLibrary: 'Bibliothèque de maps', mapHint: 'Maps préparées hors table (murs, lumières...). « Copier vers » en met une copie dans une table.',
    newMap: 'Nouvelle map', editMap: 'Éditer', copyTo: 'Copier vers…', toLibrary: 'Copier dans la bibliothèque', fromLibrary: '+ depuis la bibliothèque', copiedTo: 'Copiée vers',
    tableSettings: 'Réglages de la table', mapName: 'Nom de la map',
    chatHintGm: 'Message, /jet, ou @Fiche pour faire parler… (Maj+Entrée : nouvelle ligne)', narrator: 'narration (italique)', chatToDynamic: 'Replier automatiquement', chatToPinned: 'Garder ouvert',
    life: 'État', lifeAuto: 'Auto (PV de la fiche)', lifeDead: 'Forcer : mort', lifeAlive: 'Forcer : vivant', lifeHint: 'Mort = noir et blanc pour tout le monde. Auto : mort à 0 PV ou moins.', close: 'Fermer', color: 'Couleur', choose: 'Choisir…',
    picture: 'Image du personnage', newPortrait: 'Nouveau portrait', cropToken: 'Recadrer le token', readyToken: 'Token tout fait', zoom: 'Zoom',
    cropHint: 'Glisse pour déplacer, molette ou curseur pour zoomer.',
    lockText: 'Enregistrer la description (la verrouille)', unlockText: 'Modifier la description',
    talentActive: "Coché : s'applique à tous tes tests de stat", talentsOn: 'Talents cochés, sur les tests de stat', talentHint: "Coche un talent pour qu'il s'applique à tous tes tests de stat.", description: 'Description',
    compThis: 'Cette table', compGlobal: 'Global', npcs: 'PNJ', newItem: 'Nouvel objet', newSpell: 'Nouveau sort', visibleToPlayers: 'Visible des joueurs même sans fiche qui le porte',
    autoHint: "Créée depuis une fiche : elle suit la fiche tant que tu ne la modifies pas", staleCopy: "L'original (hors table) a changé depuis la copie", updateCopy: 'Mettre à jour',
    compGmHint: 'Tout objet ou sort nommé sur une fiche arrive ici tout seul. Les joueurs voient ce qui est sur leurs fiches, plus ce que tu coches 👁.',
    compPlayerHint: 'Ici apparaissent les objets et sorts de tes fiches, et ce que le MJ te montre.', npcHint: 'Coche les fiches à montrer aux joueurs dans le compendium (nom et image seulement).',
    shownToPlayers: 'Montré aux joueurs (PNJ)', addToTable: 'Ajouter à la table', inThisTable: 'dans cette table', outside: 'Hors table',
    campaigns: 'Campagnes', campaign: 'Campagne', noCampaign: '— sans campagne —', newCampaign: 'Nouvelle campagne', linkedSystem: 'Système lié', noLinkedSystem: '— pas de système lié —',
    campaignHint: "Une campagne relie des tables d'une même histoire : ce qu'elles créent porte son nom (filtre du compendium global), et son système lié sert de règles de départ.",
    systemsLib: 'Bibliothèque de systèmes', systemsHint: "Les règles d'une table enregistrées sous un nom (onglet Système d'une table), à appliquer à d'autres tables.",
    saveSystemAs: 'Enregistrer ces règles…', updateSystem: 'Écraser un système enregistré…', applySystem: 'Appliquer un système enregistré…', systemName: 'Nom du système enregistré',
    confirmOverwrite: 'Remplacer ce système enregistré par les règles de cette table ?', diffTitle: 'Changements', noDiff: 'Aucune différence avec les règles actuelles.',
    applyNow: 'Appliquer', cancel: 'Annuler', applyLinked: 'Cette campagne a un système lié. Voici ce qui changerait dans les règles de la table :',
    opAdded: 'ajouté', opRemoved: 'retiré', opChanged: 'modifié',
    chat: 'Chat', sheets: 'Fiches', table: 'Table', rules: 'Règles', system: 'Système',
    chatHint: 'Message ou /jet… (/gm pour le MJ seul)', speakingAs: 'En tant que', noChar: '— aucun personnage —',
    seeMore: 'Voir plus', chatSmaller: 'Texte du chat plus petit', chatBigger: 'Texte du chat plus grand', chatSoundHint: 'Son à chaque nouveau message des autres (clic : couper / remettre)', typingOne: '{names} écrit…', typingMany: '{names} écrivent…',
    resizeSide: 'Glisser : largeur · double-clic : largeur par défaut',
    searchSheets: 'Chercher une fiche (nom ou @alias)…', modStepHint: 'Ajouter au modificateur', hideName: 'Masquer le nom aux joueurs', hideNameHint: 'Les joueurs voient « ??? » partout (jeton, chat, compendium, pop-ups). Toi, tu vois toujours le vrai nom.', hideImage: 'Masquer l’image aux joueurs', hideImageHint: 'Les joueurs voient une image par défaut à la place du portrait et du jeton.',
    emptyText: 'Rien d’écrit pour l’instant.', emptyTextEdit: 'Rien d’écrit : cliquer pour écrire', insertImage: 'Insérer une image', rest: 'Lit', restHint: 'Se reposer : PV et mana au maximum (un message dans le chat, avec annuler)', restDone: '{name} a regagné {hp} PV et {mp} mana et est maintenant au maximum.', restUndone: '(annulé)', restUndoHint: 'Remettre les PV et la mana d’avant', imageUpload: 'Envoyer une image', imageHint: 'PNG, JPEG, WebP ou GIF (5 Mo au plus pour les joueurs) ; l’image va dans le texte à la place du curseur.', imageAdded: 'Image ajoutée : enregistre le texte pour la garder.', editorHint: 'Markdown : **gras**, *italique*, __souligné__, # titre, - liste, 1. liste, [pdmg 2d6 | libellé]', bold: 'Gras', italic: 'Italique', underline: 'Souligné', heading: 'Titre', bulletList: 'Liste à puces', numberedList: 'Liste numérotée', rollButton: 'Bouton de jet', rollLabel: 'Libellé', rollType: 'Type de jet', formula: 'Formule', preview: 'Aperçu :', insert: 'Insérer',
    notesTab: 'Notes', notesMine: 'Mes notes', notesGm: 'Notes du MJ', notesMineHint: 'Privées : toi seul les vois, sur tous tes appareils.', notesGmHint: 'Privées : seuls les MJ de cette table les voient.', notesShared: 'Notes communes', notesSharedHint: 'Toute la table (et le MJ) les lit et les modifie.', lastEditBy: 'modifiées par {name} le', notesChangedMeanwhile: '{name} a enregistré les notes communes pendant que tu écris. À l’enregistrement, tu pourras fusionner.', notesConflict: '{name} a modifié les notes communes depuis que tu as commencé. Fusionner les deux versions (tu les reliras avant d’enregistrer) ou recharger la sienne (tes changements sont perdus) ?', merge: 'Fusionner', reloadTheirs: 'Recharger', mergeConflicts: '{n} passage(s) modifié(s) des deux côtés : les deux versions sont gardées l’une après l’autre. Relis avant d’enregistrer.', entrySettings: 'Réglages',
    uvttImport: "Importer une carte Dungeondraft (.dd2vtt)", uvttHint: "Fichier .uvtt, .dd2vtt (Dungeondraft) ou .df2vtt (DungeonFog) : l’image, la grille, les murs (tangibles et opaques) et les portes. Le nom vient du champ ci-dessus, sinon du fichier.", uvttDone: "Carte importée : {walls} murs et {doors} portes.",
    live: "Radio", ytOldHint: "Ancien son YouTube (lecteur intégré, retiré) : clique pour le télécharger une fois, il redevient jouable.", yt_probing: "lien en cours de lecture…", yt_downloading: "téléchargement", yt_saving: "enregistrement…", yt_done: "prêt", yt_error: "erreur", ytdlpHint: "yt-dlp récupère les sons YouTube. YouTube change souvent : s'il ne marche plus, mets-le à jour ici (pas besoin de reconstruire l'image).", ytdlpBusy: "yt-dlp : mise à jour…", ytdlpMissing: "pas installé", ytdlpUpdate: "Mettre à jour yt-dlp",
    sort_az: "A → Z", sort_za: "Z → A", sort_new: "Création (récent d’abord)", sort_old: "Création (ancien d’abord)", openWindow: "Ouvrir dans une fenêtre", gmLong: "MJ (tous les MJ de la table)",
    frozenBanner: "Le MJ a figé les jetons : personne ne bouge pour l’instant.", freeze: "Figer", unfreeze: "Dégeler", freezeHint: "Empêche les joueurs de bouger leurs jetons (le serveur refuse). Toi, tu bouges tout.", sceneImage: "Image de fond affichée (pour tout le monde)", order: "Ordre", toFront: "Devant", toBack: "Derrière", toFrontHint: "Au premier plan, au-dessus des autres jetons", toBackHint: "À l’arrière-plan, sous les autres jetons", fromLink: "Depuis un lien", pasteLink: "Colle le lien de l’image (le serveur la télécharge et la garde) :", downloading: "Téléchargement…", noGrid: "Sans grille", noGridHint: "La grille n’est plus dessinée, mais elle marche toujours pareil (déplacements, aimantation).", sceneImages: "Images de fond", sceneImagesHint: "Plusieurs images pour la même scène (jour / nuit, avant / après…). Murs, lumières et jetons ne changent pas. Choisis celle affichée ici ou en haut de la carte.", shown: "affichée", show: "Afficher", addImage: "Image", tokensCopied: "{n} jeton(s) copié(s) : Ctrl+V pour les coller sous le pointeur.",
    newChar: 'Nouveau personnage', back: 'Retour', del: 'Supprimer', confirmDel: 'Supprimer définitivement ?', confirmDelThing: 'Supprimer « {name} » ?', dragToMove: 'Glisser pour déplacer', spellLockedHint: 'Modifiable avec ✎ Modifier', costType: 'Ressource dépensée', statsLockedHint: 'Stats verrouillées : cliquer pour pouvoir les modifier', statsUnlockedHint: 'Stats modifiables : cliquer pour les verrouiller', unnamed: 'sans nom', placeToken: 'Poser un jeton',
    level: 'Niveau', cls: 'Classe', element: 'Élément', owner: 'Joueur',
    hp: 'PV', temp: 'Temp.', mp: 'Mana', fav: 'Faveurs', actions: 'Actions', moveBonus: 'Déplacement', defP: 'DP', defM: 'DM',
    base: 'Base', item: 'Objets', passive: 'Passif', total: 'Total', points: 'Points', modifier: 'Modificateur de jet', statsTitle: 'Stats',
    talents: 'Talents', spells: 'Sorts', items: 'Équipement', notes: 'Background', currency: 'Monnaie', add: 'Ajouter', cast: 'Lancer', use: 'Utiliser', spellUsed: '{name} utilise {spell} ({cost})', costFree: 'gratuit',
    armed: 'Armé', continuous: 'Continu', equipped: 'Équipé', qty: 'Qté', bonuses: 'Bonus (ex. for+2 agi-1)', cost: 'Coût', effect: 'Effet', effectHint: 'Effet : **gras**, boutons [pdmg 2d30 | physique], [str +2|label]', tier: 'Palier',
    critSuccess: 'Réussite critique', success: 'Réussite', failure: 'Échec', critFailure: 'Échec critique',
    reroll: 'Relancer (faveur)', apply: 'Appliquer', noTarget: 'Sélectionnez un jeton sur la carte.', applied: 'Appliqué', undoApply: 'Annuler cette application',
    scenes: 'Scènes', newScene: 'Nouvelle scène', mapImage: 'Image de la carte', activate: 'Afficher aux joueurs', active: 'Active', grid: 'Grille (px)', offset: 'Décalage X / Y',
    addToken: 'Ajouter un jeton', tokenName: 'Nom du jeton', players: 'Joueurs', gm: 'MJ', player: 'Joueur',
    size: 'Taille', hidden: 'Caché', linked: 'Personnage lié', none: '— aucun —', tokenImage: 'Image du jeton',
    derived: 'Valeurs dérivées', quick: 'Jets rapides', rulesText: 'Texte des règles', rawJson: 'JSON complet', moveSpeed: 'Vitesse des tokens (cases par seconde)', moveSpeedHint: 'La vitesse à laquelle un token suit son chemin sur la carte, sur toutes les pages (2,5 par défaut ; une animation ne dure jamais plus que 12 cases à cette vitesse).', onlyMention: 'Le message ne dit rien : écrivez ce que dit le personnage après son @.', unknownError: 'Une erreur est survenue (sans message). Réessayez ; si cela continue, rechargez la page.',
    mapTooBig: 'Cette carte est trop grande pour un navigateur ({size} px) : rien n’a été envoyé. Réduisez-la à environ {advised} px sur son plus grand côté.',
    imageUnreadable: 'Le navigateur ne peut pas ouvrir cette image (taille lue : {size} px). Rien n’a été envoyé : essayez une image plus petite (environ 8000 px de côté au plus) ou un autre format.', rawJsonBad: 'Le JSON complet n’est pas valide :', manualSheets: 'Mode manuel (la valeur tapée remplace la formule) :', validate: 'Tester', save: 'Enregistrer', reset: 'Réinitialiser', export: 'Exporter', import: 'Importer',
    formulaTest: 'Tester une formule', saved: 'Enregistré', empty: 'Rien ici pour le moment.', roll: 'Jet', rolling: 'Jet',
    invWeapons: 'Armes', invArmor: 'Armures et équipement', invConsumable: 'Consommables', invBag: 'Sacs', invOther: 'Autres objets',
    equipSlots: "Emplacements d'équipement", unequipped: 'Non équipé', slots: 'Emplacement', slotsExpr: 'Emplacements possibles', noExpr: "Aucune expression : l'objet ne peut être que porté (« Autre »).",
    slotChoices: 'choix possibles', emptySlot: 'vide', noFit: 'Aucun objet compatible.', toggle: 'Détails',
    toolRect: 'Rectangle', toolCircle: 'Cercle', toolCurve: 'Courbe', toolEdit: 'Éditer', undo: 'Annuler', snap: 'Aimantation', snapGrid: 'Grille', snapHalf: 'Demi-case', snapOff: 'Libre',
    viewAs: 'Voir comme', viewPlayers: 'Tous les joueurs', viewSelected: 'Jeton sélectionné', sight: 'Partage sa vue', sightHint: 'Ce jeton donne sa vue à tous les joueurs (allié, porteur de torche...)',
    noViewers: "Aucun jeton ne donne la vue : le brouillard est total. Lie un jeton à un personnage de joueur, coche « Partage sa vue », ou choisis « Jeton sélectionné ».",
    noViewersPlayer: "Aucun jeton à toi sur cette scène : le MJ doit lier un jeton à ton personnage.",
    wallInWay: 'Un mur ou une porte fermée bloque ce chemin.',
    portrait: 'Portrait', toComp: 'Enregistrer au compendium', fromComp: '+ compendium', journal: 'Journal', sound: 'Son', compendium: 'Compendium',
    newEntry: 'Nouvelle entrée', edit: 'Modifier', showPlayers: 'Montrer aux joueurs', visibility: 'Visible par', visGM: 'MJ seul', visAll: 'Tout le monde', visCustom: 'Joueurs choisis',
    image: 'Image', body: 'Texte', title: 'Titre', play: 'Lecture', stop: 'Stop', stopAll: 'Tout arrêter', loop: 'Boucle', volume: 'Volume', uploadAudio: 'Ajouter un son',
    unlock: 'Activer le son', mute: 'Muet', toolSelect: 'Sélection', toolWall: 'Mur', toolDoor: 'Porte', toolLight: 'Lumière', toolReveal: 'Révéler', toolErase: 'Gomme',
    fog: 'Brouillard', dark: 'Obscurité', playerView: 'Vue joueurs', radius: 'Rayon', vision: 'Vision (cases, 0 = aucune)', light: 'Lumière (cases)',
    clearWalls: 'Effacer les murs', clearReveal: 'Effacer les zones révélées', clearLights: 'Effacer les lumières', view: 'Voir', template: 'Enregistrer comme modèle',
    instantiate: 'Créer + jeton', statsEditor: 'Statistiques', aliases: 'Alias (séparés par des virgules)', kind: 'Type', dtype: 'Dégâts', tiers: 'Paliers de maîtrise',
    charRules: 'Création de personnage', baseStat: 'Stat de départ', startPoints: 'Points de départ', startMax: 'Max au départ', spellStats: 'Jets de sorts (armé / non armé)', spellStat: 'Stat utilisée au lancement', defaultSpellStat: 'Stat des nouveaux sorts', defaultSpellStatHint: 'La stat qu’un nouveau sort utilise au lancement (chaque sort peut ensuite en choisir une autre)', startPointsHint: 'Les points à dépenser au niveau 1', levelPoints: 'Points gagnés à chaque niveau', levelPointsHint: 'Une formule, lvl = le niveau atteint : ce qu’elle donne s’ajoute au total à chaque niveau à partir du 2. « lvl - 1 » : +1 au niveau 2, +2 au 3… ; « 3 » : 3 points par niveau.', pointsGained: 'Gagnés', pointsTotal: 'Total',
    rollTypes: 'Types de jets', idHint: 'Changer un id remet la stat à zéro sur les fiches existantes.', soundHint: 'Les sons se lancent pour tous les joueurs en même temps.',
    noPlayersTokens: 'Aucun jeton de joueur : le brouillard est total.',
    alias: 'Alias @', aliasAuto: 'depuis le nom', aliasHint: "Pour la narration : @alias dans le chat (sans espaces, unique dans la table, visible par le MJ seul). Vide : suit le nom.",
    search: 'Rechercher', newOne: 'Nouveau', fromCompendium: 'Depuis le compendium', noMatch: 'Aucun résultat.', compEmpty: 'Rien de cette catégorie dans le compendium.',
    toolTp: 'Case de TP', tpGroup: 'Groupe', tpNewGroup: '+ nouveau groupe', tpLinked: 'Liée au groupe', tpHint: 'Un token posé ici apparaît en fantôme sur les autres cases du groupe ; le joueur peut prendre le fantôme pour continuer de l’autre côté.',
    okBtn: 'OK', damage: 'Dégâts', tookDamage: 'a pris {n} dégâts',
    paneToDynamic: 'Replier automatiquement', dockFold: 'Replier les onglets (leurs icônes ouvrent des fenêtres)', dockUnfold: 'Déplier les onglets', paneToPinned: 'Garder ouvert', panels: 'Onglets', popOut: 'Détacher en fenêtre', dockBack: 'Remettre dans les onglets',
    floating: 'en fenêtre', allFloating: 'Tous les onglets sont en fenêtres.',
    toolTWall: 'Mur tangible', toolAntiLight: 'Anti-lumière', wallKind: 'Type de mur dessiné', wallBoth: 'Mur + tangible', wallTitle: 'Mur',
    isDoor: 'Porte', doorOpen: 'Ouverte', doorLocked: 'Verrouillée', doorLockedHint: 'Seul le MJ peut l’ouvrir ou la fermer.',
    blocksMove: 'Bloque le mouvement', blocksMoveHint: 'Les joueurs ne peuvent pas déplacer leur token au travers (le MJ si).', blocksSight: 'Bloque la vue et la lumière',
    sharedVision: 'Vision partagée', sharedVisionHint: 'Les joueurs voient aussi par les tokens des fiches qu’ils ne font que voir.',
    darkvision: 'Darkvision', darkvisionHint: 'Voit toute sa zone de vision sans lumière (en noir et blanc là où il fait noir).',
    exploreMemory: 'Mémoire d’exploration', exploreHint: 'Ce qu’un joueur a déjà vu reste assombri au lieu de redevenir noir (sans les tokens).',
    resetExplore: 'Réinitialiser l’exploration…', everyone: 'Tous les joueurs', confirmResetExplore: 'Effacer ce qui a été exploré sur cette scène ?',
    playersWin: 'La lumière des joueurs l’emporte', playersWinHint: 'Les lumières portées par les tokens des joueurs ne sont pas éteintes par cette zone.',
    // ROADMAP 3 (fr)
    exportTable: "Sauvegarder",
    exportTableHint: "Télécharger une sauvegarde complète de la table (règles, scènes, fiches, chat, journal, compendium, sons, joueurs, fichiers)",
    importTable: "Restaurer une table…",
    importTableHint: "Crée une nouvelle table depuis une sauvegarde (.zip). Si l'adresse ou le nom sont pris, un suffixe est ajouté.",
    importing: "Import en cours…",
    imported: "Importé",
    makePack: "Pack",
    makePackHint: "Un pack de campagne : coche ce qu'il contient. Importé dans une table, tout y est copié avec le tag de la campagne (pas de chat ni de joueurs).",
    packSystem: "Le système de la campagne",
    download: "Télécharger",
    packs: "Packs de campagne",
    importPack: "Importer un pack…",
    importPackHint: "Copie dans cette table le contenu d'un pack (.zip) : objets, sorts, fiches, maps, journal, sons.",
    applyPackSystem: "Appliquer aussi son système",
    applyPackSystemHint: "Le système du pack remplace les règles de cette table (il est de toute façon gardé dans la bibliothèque de systèmes).",
    pack_items: "objets",
    pack_spells: "sorts",
    pack_actors: "fiches",
    pack_scenes: "maps",
    pack_journals: "entrées de journal",
    pack_sounds: "sons",
    sortBy: "Trier par",
    sortName: "Nom",
    sortDate: "Date d'ajout",
    noGroup: "Sans groupe",
    searchSounds: "Rechercher (nom, groupe, tag)",
    soundOrganize: "Groupe, sous-groupe et tags",
    soundGroup: "Groupe",
    soundSubgroup: "Sous-groupe",
    soundTags: "Tags",
    soundTagsHint: "séparés par des virgules",
    youtubeUrl: "Lien d'une vidéo YouTube",
    youtubeSound: "Musique YouTube",
    youtubeHint: "Colle un lien YouTube : une vidéo est téléchargée par le serveur (l'audio seul) et devient un son comme les autres ; un live devient une radio relayée par le serveur (quelques secondes de retard). Les joueurs n'ont jamais besoin d'accéder à YouTube.",
    showTo: "Montrer à…",
    alsoInCompendium: "Le rendre aussi visible dans le compendium des joueurs",
    eyeNpcHint: "Les joueurs choisis voient le portrait et le nom seulement, dans une fenêtre qu'ils ferment eux-mêmes. Rien n'est gardé.",
    eyeJournalHint: "Les joueurs choisis voient toute l'entrée, dans une fenêtre qu'ils ferment eux-mêmes. Rien n'est gardé.",
    shownTo: "Montré à {n} joueur(s)",
    zoomImage: "Cliquer pour agrandir",
    openJournal: "Ouvrir dans le journal",
    journalVisibleHint: "Montrer aux joueurs dans leur compendium",
    race: "Race",
    bioLabels: "Champs de la bio",
    bioLabelsHint: "Les champs de la bio des fiches : ajouter, renommer (dans chaque langue ; vide = le nom par défaut), supprimer. Le niveau ne se supprime pas (lvl dans les formules), ni un champ utilisé par une formule. Les fiches gardent la valeur d'un champ supprimé.",
    popOutSheet: "Ouvrir la fiche dans une fenêtre",
    pcs: "PJ",
    tokenShort: "Jeton",
    placeTokenHint: "Le jeton suit la souris : clic sur la carte pour le poser, Échap pour annuler",
    unlockItem: "Modifier cet équipement (débloque ses champs)",
    lockItem: "Enregistrer (verrouille les champs)",
    manualMode: "Mode manuel (MJ)",
    manualHint: "MJ seulement : saisir à la main PV max, mana max, faveurs max, actions et défenses de cette fiche. Vide = la formule ; une valeur la remplace ; +X ou -X (ou +formule) s'ajoute au résultat de la formule.",
    foldHint: "Double-clic : replier / déplier",
    freeReroll: "Relancer (gratuit)",
    freeRerollHint: "MJ seulement : relance sans dépenser de faveur",
    shapeLine: "Ligne",
    wallTangible: "Tangible",
    wallTangibleHint: "Bloque le mouvement des joueurs (le MJ passe)",
    wallOpaque: "Opaque",
    wallOpaqueHint: "Bloque la vue ET la lumière",
    toolDoorHint: "Le segment est une porte (fermée : bloque tout ; ouverte : rien)",
    doorLineOnly: "Seule une ligne peut être une porte",
    revealRect: "Révéler : rectangle",
    revealLasso: "Révéler : lasso (main levée)",
    revealPoly: "Révéler : polygone (clic sur chaque coin)",
    selectWhat: "Sélectionner…",
    sel_tokens: "Tokens",
    sel_walls: "Murs",
    sel_doors: "Portes",
    sel_lights: "Lumières",
    sel_tps: "Cases de TP",
    sel_reveal: "Zones révélées",
    selectedCount: "{n} éléments sélectionnés",
    groupHint: "Glisse l'un d'eux pour tout déplacer. Suppr : tout supprimer, Ctrl+Z : annuler.",
    delKey: "Supprimer (Suppr)",
    fitMap: 'Ajuster la vue',
    creatures: "Créatures",
    noCreatures: "Aucune créature : coche « Créature » dans l'en-tête d'une fiche pour en faire un modèle.",
    creatureOne: "Créature",
    creatureHint: "Fiche modèle de créature : chaque jeton posé crée une copie numérotée et indépendante de cette fiche (Loup 1, Loup 2…).",
    placeCreatureHint: "Le jeton suit la souris : clic sur la carte pour poser une nouvelle copie de cette créature, Échap pour annuler",
    copyOf: "Copie de la créature « {name} » : elle disparaît avec son jeton.",
    saveCreature: "Enregistrer comme fiche de créature",
    saveCreatureHint: "Crée un nouveau modèle de créature à partir de cette copie telle qu'elle est maintenant (le modèle d'origine ne change pas)",
    saveCreatureName: "Nom de la nouvelle fiche de créature :",
    creatureSaved: "Fiche de créature « {name} » créée",
    foldGroup: "Clic : replier / déplier",
    foldAll: "Replier toutes les catégories",
    unfoldAll: "Déplier toutes les catégories",
    gallery: "Galerie",
    galleryHint: "Choisir une image déjà envoyée dans cette table ou sa campagne",
    galleryEmpty: "Aucune image envoyée dans cette table ou sa campagne pour l'instant.",
    hideFromPlayers: "Masquer aux joueurs :",
    hideEntryHint: "Les joueurs voient « ??? », l'image par défaut ou pas de texte. Toi, tu vois tout (barré).",
    hideWhatName: "le nom",
    hideWhatImage: "l'image",
    hideWhatBody: "la description",
    hiddenFromPlayers: "Masqué aux joueurs",
    chooseType: "— Choisir le type —",
    chooseTypeFirst: "Choisis d'abord le type de l'objet (arme, armure…)",
    descHidden: "Description masquée par le MJ.",
  },
  en: {
    // 0.6.5 (pass 6B)
    rollNotYourToken: "The selected token is not yours: you cannot roll with its sheet (deselect it to roll as usual).",
    castCancelled: "cancelled", cancelCast: "Cancel the cast", cancelCastHint: "Gives the spell's cost (mana or HP) back to the sheet that paid it; the roll stays, struck through", cancelCastConfirm: "Cancel this cast and give its cost back?",
    undoReroll: "Undo the reroll", undoRerollHint: "Goes back to the result before the last reroll and gives the favor back to the sheet that paid it (one click per reroll)",
    statsAllChecks: "All checks", statsWithRerolls: "With rerolls", statsFirstOnly: "First rolls only",
    statsPlayerHint: "You see the stat checks of the PCs and of the sheets you may see.", statsByActor: "Per character", statsSheet: "Sheet", statsPickSheet: "Click: keep only this sheet",
    magEmpty: "The magazine is empty: reload.", magFull: "The magazine is already full.", noAmmo: "No ammunition left.",
    ammoOn: "Magazine", ammoHint: "This weapon has a magazine and ammunition", ammoMag: "Magazine", ammoMagMax: "Magazine size", ammoTotal: "Ammo",
    ammoFire: "Fire", ammoFireHint: "Takes one round out of the magazine", ammoReload: "Reload", ammoReloadHint: "Fills the magazine from the ammunition left",
    spellButtons: "Buttons",
    rollStats: "Roll stats", rollStatsHint: "Statistics of the table's rolls, recorded at each roll (a roll deleted from the chat still counts). A reroll counts for whoever made it.", statsFrom: "From", statsTo: "to", statsAllPlayers: "All players", statsAllSheets: "All sheets", statsAllTypes: "All types", statsClear: "Clear the filters", statsCount: "Rolls", statsAverage: "Average", statsRerolls: "Rerolls", statsChecks: "Stat checks", statsFirstDie: "First die", statsExpected: "expected", statsTooMany: "Too many faces for a chart",
    passiveHint: "Passive, in half points (two trainings = one point); the total is rounded down",
    bioExists: "This field already exists", bioLevelLocked: "The level feeds the formulas (lvl): it can be renamed, not deleted",
    resetFavors: "Reset favors", resetFavorsHint: "Puts the favors of every PC and NPC of the table back to their maximum", confirmResetFavors: "Put the favors of every PC and NPC of the table back to their maximum?", favorsReset: "Favors back to their maximum ({n} sheets)",
    favorFromTokenHint: "The favor comes from the sheet of the selected token (a sheet you can edit)", favorNeedsToken: "Select one of your tokens first: its sheet pays the favor. Nothing was spent.", favorOneToken: "Select a single token to pay the favor. Nothing was spent.", favorNotYours: "This token is not yours: the favor must come from a sheet you can edit. Nothing was spent.", favorNone: "{name} has no favor left. Nothing was spent.",
    multHint: "Multiplier: each hit multiplied (rounded up), then the defense taken off. 0 immune, 0.5 resistant, 1 normal, 2 weak spot", ignoreDef: "ignores defenses", ignoreDefHint: "No reduction by DP / DM", badMult: "Invalid multiplier (a number ≥ 0, e.g. 0.5)", multImmune: "immune", multResist: "resistant", multNormal: "normal", multWeak: "weak spot",
    modBonusHint: "Bonus (roll-under d20: −3 makes the check easier). One button at a time; click it again to turn it off.", modMalusHint: "Malus (+3 makes the check harder). One button at a time; click it again to turn it off.", modFreeHint: "Free modifier, added to the picked button; back to zero after the roll",
    pause: "Pause", resume: "Resume",
    dingVolume: "Notification volume (apart from the music)",
    nameHidden: "Name hidden from players", imageHidden: "Picture hidden from players",
    originalRoll: "A result before a reroll",
    bubblePin: "Click: pin the chat again",
    chatTimeHint: "Show when each message was sent",
    olderMessages: "↑ Older messages", chatStart: "— start of the chat —", chatExportHint: "Download the whole chat history (.json, with the real names)",
    hpBar: "HP bar", hpBarGm: "GM only", hpBarAll: "Everyone", hpBarHint: "Who sees the HP bar under the token. \"GM only\": the GM and the players who can see the sheet.",
    tokenSize: "Token size", tokenSizeHint: "Size (in cells) of the token when it is put on the map",
    sel_pins: "Journal entries", pinOnMap: "Pin on the map", pinStyle: "Look", pinPin: "Pin", pinToken: "Token", pinHint: "Click on the map to put the entry down (Esc: cancel). Players only see it if they may read the entry.", pinTitle: "Journal entry", openEntry: "Open", noScene: "No scene on screen",
    toolRuler: "Ruler", rulerHint: "drag to measure in cells, click: a step, double-click / right click / Esc: end; the others see it",
    wallsCount: "{n} walls", mixed: "mixed",
    mapFilter: "Campaign:", allCampaigns: "All campaigns", otherMaps: "Other maps",
    renameScene: "Rename the scene",
    name: 'Name', logout: 'Switch player',
    tables: 'Tables', chooseTable: 'Pick your table', noTables: 'No public table yet. Ask your GM for the link.',
    pickPlayer: 'Who are you?', taken: 'already playing', you: 'you', noSlots: 'The GM has not created any player at this table yet.', tableNotFound: 'There is no table at this address.',
    kicked: 'The GM disconnected you.', tableGone: 'This table was deleted.', allTables: 'All tables',
    gmHome: 'GM home', newTable: 'New table', tableName: 'Table name', tableAddress: 'Address', listed: 'Listed (shown on the home page)', unlisted: 'unlisted', listedShort: 'listed',
    openTable: 'Open', online: 'online', playersShort: 'players', confirmTable: 'Type the table address to delete it with everything in it:',
    devMode: 'Dev mode: ADMIN_SECRET is empty, so /admin is open to anyone who can reach the server. See the README.',
    addPlayer: 'Add a player', kick: 'Disconnect', playerLink: 'Link for players', copyLink: 'Copy', copied: 'Copied',
    perms: 'Player rights', permOwner: 'Owner', permEdit: 'Edit', permView: 'View only', permNone: 'None', viewOnly: 'View only: you cannot change this sheet.',
    mapLibrary: 'Map library', mapHint: 'Maps prepared outside any table (walls, lights...). "Copy to" puts a copy into a table.',
    newMap: 'New map', editMap: 'Edit', copyTo: 'Copy to…', toLibrary: 'Copy to the library', fromLibrary: '+ from the library', copiedTo: 'Copied to',
    tableSettings: 'Table settings', mapName: 'Map name',
    chatHintGm: 'Message, /roll, or @Sheet to speak as… (Shift+Enter: new line)', narrator: 'narration (italics)', chatToDynamic: 'Fold away automatically', chatToPinned: 'Keep open',
    life: 'State', lifeAuto: 'Auto (sheet HP)', lifeDead: 'Force: dead', lifeAlive: 'Force: alive', lifeHint: 'Dead = black and white for everyone. Auto: dead at 0 HP or less.', close: 'Close', color: 'Colour', choose: 'Choose…',
    picture: 'Character picture', newPortrait: 'New portrait', cropToken: 'Frame the token', readyToken: 'Ready-made token', zoom: 'Zoom',
    cropHint: 'Drag to move, wheel or slider to zoom.',
    lockText: 'Save the description (locks it)', unlockText: 'Edit the description',
    talentActive: 'Ticked: applies to all your stat checks', talentsOn: 'Ticked talents, on stat checks', talentHint: 'Tick a talent to apply it to all your stat checks.', description: 'Description',
    compThis: 'This table', compGlobal: 'Global', npcs: 'NPCs', newItem: 'New item', newSpell: 'New spell', visibleToPlayers: 'Visible to players even without a sheet carrying it',
    autoHint: 'Created from a sheet: it follows the sheet until you edit it', staleCopy: 'The original (outside tables) changed since the copy', updateCopy: 'Update',
    compGmHint: 'Every item or spell named on a sheet lands here by itself. Players see what is on their sheets, plus what you tick 👁.',
    compPlayerHint: 'The items and spells of your sheets show here, plus whatever the GM shows you.', npcHint: 'Tick the sheets to list for players in the compendium (name and picture only).',
    shownToPlayers: 'Shown to players (NPC)', addToTable: 'Add to this table', inThisTable: 'in this table', outside: 'Outside tables',
    campaigns: 'Campaigns', campaign: 'Campaign', noCampaign: '— no campaign —', newCampaign: 'New campaign', linkedSystem: 'Linked system', noLinkedSystem: '— no linked system —',
    campaignHint: 'A campaign ties together tables of one story: what they create carries its name (global compendium filter), and its linked system is their starting rules.',
    systemsLib: 'System library', systemsHint: "A table's rules saved under a name (a table's System tab), to apply to other tables.",
    saveSystemAs: 'Save these rules…', updateSystem: 'Overwrite a saved system…', applySystem: 'Apply a saved system…', systemName: 'Name of the saved system',
    confirmOverwrite: "Replace this saved system with this table's rules?", diffTitle: 'Changes', noDiff: 'No difference with the current rules.',
    applyNow: 'Apply', cancel: 'Cancel', applyLinked: "This campaign has a linked system. Here is what would change in the table's rules:",
    opAdded: 'added', opRemoved: 'removed', opChanged: 'changed',
    chat: 'Chat', sheets: 'Sheets', table: 'Table', rules: 'Rules', system: 'System',
    chatHint: 'Message or /roll… (/gm for GM-only)', speakingAs: 'As', noChar: '— no character —',
    seeMore: 'See more', chatSmaller: 'Smaller chat text', chatBigger: 'Bigger chat text', chatSoundHint: 'A sound for every new message from others (click: mute / unmute)', typingOne: '{names} is typing…', typingMany: '{names} are typing…',
    resizeSide: 'Drag: width · double-click: default width',
    searchSheets: 'Search a sheet (name or @alias)…', modStepHint: 'Add to the modifier', hideName: 'Hide the name from players', hideNameHint: 'Players see "???" everywhere (token, chat, compendium, pop-ups). You always see the real name.', hideImage: 'Hide the picture from players', hideImageHint: 'Players see a default picture instead of the portrait and the token.',
    emptyText: 'Nothing written yet.', emptyTextEdit: 'Nothing written: click to write', insertImage: 'Insert an image', rest: 'Bed', restHint: 'Rest: HP and mana back to their maximum (a message in the chat, with undo)', restDone: '{name} regained {hp} HP and {mp} mana and is now at full.', restUndone: '(undone)', restUndoHint: 'Put back the HP and mana from before', imageUpload: 'Upload an image', imageHint: 'PNG, JPEG, WebP or GIF (5 MB at most for players); the image goes into the text at the caret.', imageAdded: 'Image added: save the text to keep it.', editorHint: 'Markdown: **bold**, *italic*, __underlined__, # heading, - list, 1. list, [pdmg 2d6 | label]', bold: 'Bold', italic: 'Italic', underline: 'Underlined', heading: 'Heading', bulletList: 'Bullet list', numberedList: 'Numbered list', rollButton: 'Roll button', rollLabel: 'Label', rollType: 'Roll type', formula: 'Formula', preview: 'Preview:', insert: 'Insert',
    notesTab: 'Notes', notesMine: 'My notes', notesGm: 'GM notes', notesMineHint: 'Private: only you see them, on all your devices.', notesGmHint: 'Private: only the GMs of this table see them.', notesShared: 'Shared notes', notesSharedHint: 'The whole table (and the GM) reads and edits them.', lastEditBy: 'changed by {name} on', notesChangedMeanwhile: '{name} saved the shared notes while you are writing. When you save, you can merge.', notesConflict: '{name} changed the shared notes since you started. Merge both versions (you will read it before saving) or reload theirs (your changes are lost)?', merge: 'Merge', reloadTheirs: 'Reload', mergeConflicts: '{n} part(s) changed on both sides: both versions are kept one after the other. Read it before saving.', entrySettings: 'Settings',
    uvttImport: "Import a Dungeondraft map (.dd2vtt)", uvttHint: ".uvtt, .dd2vtt (Dungeondraft) or .df2vtt (DungeonFog) file: the image, the grid, the walls (tangible and opaque) and the doors. The name comes from the field above, else from the file.", uvttDone: "Map imported: {walls} walls and {doors} doors.",
    live: "Radio", ytOldHint: "An old YouTube sound (embedded player, removed): click to download it once, it plays again.", yt_probing: "reading the link…", yt_downloading: "downloading", yt_saving: "saving…", yt_done: "ready", yt_error: "error", ytdlpHint: "yt-dlp fetches YouTube sounds. YouTube changes often: if it stops working, update it here (no need to rebuild the image).", ytdlpBusy: "yt-dlp: updating…", ytdlpMissing: "not installed", ytdlpUpdate: "Update yt-dlp",
    sort_az: "A → Z", sort_za: "Z → A", sort_new: "Created (newest first)", sort_old: "Created (oldest first)", openWindow: "Open in a window", gmLong: "GM (every GM of the table)",
    frozenBanner: "The GM froze the tokens: nobody moves for now.", freeze: "Freeze", unfreeze: "Unfreeze", freezeHint: "Stops players from moving their tokens (the server refuses). You still move everything.", sceneImage: "Background image shown (for everybody)", order: "Order", toFront: "Front", toBack: "Back", toFrontHint: "To the front, above the other tokens", toBackHint: "To the back, under the other tokens", fromLink: "From a link", pasteLink: "Paste the image's link (the server downloads and keeps it):", downloading: "Downloading…", noGrid: "No grid", noGridHint: "The grid is not drawn any more, but it still works the same (moves, snapping).", sceneImages: "Background images", sceneImagesHint: "Several images for the same scene (day / night, before / after…). Walls, lights and tokens stay. Pick the one shown here or at the top of the map.", shown: "shown", show: "Show", addImage: "Image", tokensCopied: "{n} token(s) copied: Ctrl+V pastes them under the pointer.",
    newChar: 'New character', back: 'Back', del: 'Delete', confirmDel: 'Delete for good?', confirmDelThing: 'Delete “{name}”?', dragToMove: 'Drag to move', spellLockedHint: 'Change it with ✎ Edit', costType: 'Resource spent', statsLockedHint: 'Stats locked: click to change them', statsUnlockedHint: 'Stats can be changed: click to lock them', unnamed: 'unnamed', placeToken: 'Place token',
    level: 'Level', cls: 'Class', element: 'Element', owner: 'Player',
    hp: 'HP', temp: 'Temp', mp: 'Mana', fav: 'Favors', actions: 'Actions', moveBonus: 'Movement', defP: 'DP', defM: 'DM',
    base: 'Base', item: 'Items', passive: 'Passive', total: 'Total', points: 'Points', modifier: 'Roll modifier', statsTitle: 'Stats',
    talents: 'Talents', spells: 'Spells', items: 'Equipment', notes: 'Background', currency: 'Currency', add: 'Add', cast: 'Cast', use: 'Use', spellUsed: '{name} uses {spell} ({cost})', costFree: 'free',
    armed: 'Armed', continuous: 'Continuous', equipped: 'Equipped', qty: 'Qty', bonuses: 'Bonuses (e.g. str+2 agi-1)', cost: 'Cost', effect: 'Effect', effectHint: 'Effect: **bold**, buttons [pdmg 2d30 | physical], [str +2|label]', tier: 'Tier',
    critSuccess: 'Critical success', success: 'Success', failure: 'Failure', critFailure: 'Critical failure',
    reroll: 'Reroll (favor)', apply: 'Apply', noTarget: 'Select a token on the map first.', applied: 'Applied', undoApply: 'Undo this application',
    scenes: 'Scenes', newScene: 'New scene', mapImage: 'Map image', activate: 'Show to players', active: 'Active', grid: 'Grid (px)', offset: 'Offset X / Y',
    addToken: 'Add token', tokenName: 'Token name', players: 'Players', gm: 'GM', player: 'Player',
    size: 'Size', hidden: 'Hidden', linked: 'Linked character', none: '— none —', tokenImage: 'Token image',
    derived: 'Derived values', quick: 'Quick rolls', rulesText: 'Rules text', rawJson: 'Raw JSON', moveSpeed: 'Token speed (cells a second)', moveSpeedHint: 'How fast a token runs along its way on the map, on every page (2.5 by default; an animation never lasts longer than 12 cells at that speed).', onlyMention: 'The message says nothing: write what the character says after their @.', unknownError: 'Something went wrong (no message). Try again; if it goes on, reload the page.',
    mapTooBig: 'This map is too big for a browser ({size} px): nothing was sent. Make it about {advised} px on its longest side.',
    imageUnreadable: 'The browser cannot open this image (size read: {size} px). Nothing was sent: try a smaller image (about 8000 px a side at most) or another format.', rawJsonBad: 'The raw JSON is not valid:', manualSheets: 'Manual mode (the typed value replaces the formula):', validate: 'Test', save: 'Save', reset: 'Reset', export: 'Export', import: 'Import',
    formulaTest: 'Test a formula', saved: 'Saved', empty: 'Nothing here yet.', roll: 'Roll', rolling: 'Roll',
    invWeapons: 'Weapons', invArmor: 'Armor and gear', invConsumable: 'Consumables', invBag: 'Bags', invOther: 'Other items',
    equipSlots: 'Equipment slots', unequipped: 'Unequipped', slots: 'Slot', slotsExpr: 'Usable slots', noExpr: 'No expression: the item can only be carried ("Other").',
    slotChoices: 'choices', emptySlot: 'empty', noFit: 'No compatible item.', toggle: 'Details',
    toolRect: 'Rectangle', toolCircle: 'Circle', toolCurve: 'Curve', toolEdit: 'Edit', undo: 'Undo', snap: 'Snapping', snapGrid: 'Grid', snapHalf: 'Half cell', snapOff: 'Free',
    viewAs: 'View as', viewPlayers: 'All players', viewSelected: 'Selected token', sight: 'Shares its sight', sightHint: 'This token gives its sight to every player (ally, torch bearer...)',
    noViewers: 'No token provides sight, so the fog is total. Link a token to a player character, tick "Shares its sight", or choose "Selected token".',
    noViewersPlayer: 'None of your tokens is on this scene: the GM needs to link a token to your character.',
    wallInWay: 'A wall or a closed door blocks that way.',
    portrait: 'Portrait', toComp: 'Save to compendium', fromComp: '+ compendium', journal: 'Journal', sound: 'Sound', compendium: 'Compendium',
    newEntry: 'New entry', edit: 'Edit', showPlayers: 'Show to players', visibility: 'Visible to', visGM: 'GM only', visAll: 'Everyone', visCustom: 'Chosen players',
    image: 'Image', body: 'Text', title: 'Title', play: 'Play', stop: 'Stop', stopAll: 'Stop all', loop: 'Loop', volume: 'Volume', uploadAudio: 'Add a sound',
    unlock: 'Enable sound', mute: 'Mute', toolSelect: 'Select', toolWall: 'Wall', toolDoor: 'Door', toolLight: 'Light', toolReveal: 'Reveal', toolErase: 'Erase',
    fog: 'Fog', dark: 'Darkness', playerView: 'Player view', radius: 'Radius', vision: 'Vision (cells, 0 = none)', light: 'Light (cells)',
    clearWalls: 'Clear walls', clearReveal: 'Clear revealed areas', clearLights: 'Clear lights', view: 'View', template: 'Save as template',
    instantiate: 'Create + token', statsEditor: 'Stats', aliases: 'Aliases (comma separated)', kind: 'Kind', dtype: 'Damage', tiers: 'Knowledge tiers',
    charRules: 'Character creation', baseStat: 'Starting stat', startPoints: 'Starting points', startMax: 'Starting max', spellStats: 'Spell rolls (armed / unarmed)', spellStat: 'Stat used to cast it', defaultSpellStat: 'New spells’ stat', defaultSpellStatHint: 'The stat a new spell is cast with (each spell can then pick another one)', startPointsHint: 'The points to spend at level 1', levelPoints: 'Points gained at each level', levelPointsHint: 'A formula, lvl = the level reached: what it gives is added to the total at each level from 2 on. “lvl - 1”: +1 at level 2, +2 at 3…; “3”: 3 points a level.', pointsGained: 'Gained', pointsTotal: 'Total',
    rollTypes: 'Roll types', idHint: 'Changing an id resets that stat on existing sheets.', soundHint: 'Sounds start for every player at the same time.',
    noPlayersTokens: 'No player tokens: fog is total.',
    alias: '@ alias', aliasAuto: 'from the name', aliasHint: 'For narration: @alias in the chat (no spaces, unique in the table, seen by the GM only). Empty: follows the name.',
    search: 'Search', newOne: 'New', fromCompendium: 'From the compendium', noMatch: 'No match.', compEmpty: 'Nothing of this category in the compendium.',
    toolTp: 'TP cell', tpGroup: 'Group', tpNewGroup: '+ new group', tpLinked: 'Linked group', tpHint: 'A token standing here shows as a ghost on the other cells of the group; the player can pick up the ghost to go on from there.',
    okBtn: 'OK', damage: 'Damage', tookDamage: 'took {n} damage',
    paneToDynamic: 'Fold away automatically', dockFold: 'Fold the tabs away (their icons open windows)', dockUnfold: 'Unfold the tabs', paneToPinned: 'Keep open', panels: 'Tabs', popOut: 'Pop out into a window', dockBack: 'Put back in the tabs',
    floating: 'in a window', allFloating: 'Every tab is in a window.',
    toolTWall: 'Tangible wall', toolAntiLight: 'Anti-light', wallKind: 'Kind of wall drawn', wallBoth: 'Wall + tangible', wallTitle: 'Wall',
    isDoor: 'Door', doorOpen: 'Open', doorLocked: 'Locked', doorLockedHint: 'Only the GM can open or close it.',
    blocksMove: 'Blocks movement', blocksMoveHint: 'Players cannot move their token through it (the GM can).', blocksSight: 'Blocks sight and light',
    sharedVision: 'Shared vision', sharedVisionHint: 'Players also see through the tokens of sheets they can only view.',
    darkvision: 'Darkvision', darkvisionHint: 'Sees its whole vision zone without light (in black and white where it is dark).',
    exploreMemory: 'Exploration memory', exploreHint: 'What a player has already seen stays dimmed instead of going black again (without tokens).',
    resetExplore: 'Reset exploration…', everyone: 'All players', confirmResetExplore: 'Erase what was explored on this scene?',
    playersWin: "Players' light wins", playersWinHint: "Lights carried by players' tokens are not put out by this area.",
    // ROADMAP 3 (en)
    exportTable: "Back up",
    exportTableHint: "Download a full backup of the table (rules, scenes, sheets, chat, journal, compendium, sounds, players, files)",
    importTable: "Restore a table…",
    importTableHint: "Creates a new table from a backup (.zip). If the address or name is taken, a suffix is added.",
    importing: "Importing…",
    imported: "Imported",
    makePack: "Pack",
    makePackHint: "A campaign pack: tick what goes in. Imported into a table, everything is copied there with the campaign tag (no chat, no players).",
    packSystem: "The campaign's system",
    download: "Download",
    packs: "Campaign packs",
    importPack: "Import a pack…",
    importPackHint: "Copies a pack's content (.zip) into this table: items, spells, sheets, maps, journal, sounds.",
    applyPackSystem: "Also apply its system",
    applyPackSystemHint: "The pack's system replaces this table's rules (it is kept in the system library anyway).",
    pack_items: "items",
    pack_spells: "spells",
    pack_actors: "sheets",
    pack_scenes: "maps",
    pack_journals: "journal entries",
    pack_sounds: "sounds",
    sortBy: "Sort by",
    sortName: "Name",
    sortDate: "Date added",
    noGroup: "No group",
    searchSounds: "Search (name, group, tag)",
    soundOrganize: "Group, sub-group and tags",
    soundGroup: "Group",
    soundSubgroup: "Sub-group",
    soundTags: "Tags",
    soundTagsHint: "comma separated",
    youtubeUrl: "YouTube video link",
    youtubeSound: "YouTube music",
    youtubeHint: "Paste a YouTube link: a video is downloaded by the server (audio only) and becomes a sound like the others; a live stream becomes a radio relayed by the server (a few seconds late). Players never need to reach YouTube.",
    showTo: "Show to…",
    alsoInCompendium: "Also make it visible in the players' compendium",
    eyeNpcHint: "The chosen players see the portrait and the name only, in a window they close themselves. Nothing is kept.",
    eyeJournalHint: "The chosen players see the whole entry, in a window they close themselves. Nothing is kept.",
    shownTo: "Shown to {n} player(s)",
    zoomImage: "Click to enlarge",
    openJournal: "Open in the journal",
    journalVisibleHint: "Show to players in their compendium",
    race: "Race",
    bioLabels: "Bio fields",
    bioLabelsHint: "The bio fields of the sheets: add, rename (in each language; empty = the default name), delete. The level cannot be deleted (lvl in formulas), nor a field a formula uses. Sheets keep the value of a deleted field.",
    popOutSheet: "Open the sheet in a window",
    pcs: "PCs",
    tokenShort: "Token",
    placeTokenHint: "The token follows the mouse: click on the map to put it down, Esc to cancel",
    unlockItem: "Edit this item (unlocks its fields)",
    lockItem: "Save (locks the fields)",
    manualMode: "Manual mode (GM)",
    manualHint: "GM only: type this sheet's max HP, max mana, max favors, actions and defenses by hand. Empty = the formula; a value replaces it; +X or -X (or +formula) is added to the formula's result.",
    foldHint: "Double click: fold / unfold",
    freeReroll: "Reroll (free)",
    freeRerollHint: "GM only: reroll without spending a favor",
    shapeLine: "Line",
    wallTangible: "Tangible",
    wallTangibleHint: "Blocks players' movement (the GM goes through)",
    wallOpaque: "Opaque",
    wallOpaqueHint: "Blocks sight AND light",
    toolDoorHint: "The segment is a door (closed: blocks everything; open: nothing)",
    doorLineOnly: "Only a line can be a door",
    revealRect: "Reveal: rectangle",
    revealLasso: "Reveal: lasso (free hand)",
    revealPoly: "Reveal: polygon (click each corner)",
    selectWhat: "Select…",
    sel_tokens: "Tokens",
    sel_walls: "Walls",
    sel_doors: "Doors",
    sel_lights: "Lights",
    sel_tps: "TP cells",
    sel_reveal: "Revealed areas",
    selectedCount: "{n} things selected",
    groupHint: "Drag one of them to move them all. Delete: delete them all, Ctrl+Z: undo.",
    delKey: "Delete (Del)",
    fitMap: 'Fit to view',
    creatures: "Creatures",
    noCreatures: "No creature yet: tick “Creature” in a sheet's header to make it a model.",
    creatureOne: "Creature",
    creatureHint: "Creature model sheet: each token put down makes a numbered, independent copy of this sheet (Wolf 1, Wolf 2…).",
    placeCreatureHint: "The token follows the mouse: click on the map to put down a new copy of this creature, Esc to cancel",
    copyOf: "Copy of the creature “{name}”: it goes with its token.",
    saveCreature: "Save as a creature sheet",
    saveCreatureHint: "Makes a new creature model from this copy as it is now (the original model does not change)",
    saveCreatureName: "Name of the new creature sheet:",
    creatureSaved: "Creature sheet “{name}” created",
    foldGroup: "Click: fold / unfold",
    foldAll: "Fold every category",
    unfoldAll: "Unfold every category",
    gallery: "Gallery",
    galleryHint: "Pick an image already sent in this table or its campaign",
    galleryEmpty: "No image sent in this table or its campaign yet.",
    hideFromPlayers: "Hide from players:",
    hideEntryHint: "Players see “???”, the default picture or no text. You still see everything (struck through).",
    hideWhatName: "the name",
    hideWhatImage: "the picture",
    hideWhatBody: "the description",
    hiddenFromPlayers: "Hidden from players",
    chooseType: "— Choose the type —",
    chooseTypeFirst: "Choose the type of the item first (weapon, armor…)",
    descHidden: "Description hidden by the GM.",
  },
};
// Browser storage can be missing or throw (private window, blocked site data, and Node for the tests): reads fall back.
const stored = (k) => { try { return globalThis.localStorage?.getItem(k) ?? null; } catch { return null; } };
let lang = stored('lang') || (globalThis.navigator?.language || 'fr').slice(0, 2);
if (!DICT[lang]) lang = 'en';
export { DICT };
export const getLang = () => lang;
export const setLang = (l) => { lang = l; try { localStorage.setItem('lang', l); } catch { /* not kept */ } };
export const t = (k) => DICT[lang][k] ?? DICT.en[k] ?? k;

// ------------------------------------------------------------------ rich text
let knownTypes = new Set();
export function setKnownRollTypes(system) {
  knownTypes = new Set([
    ...system.stats.flatMap((s) => [s.id, ...s.aliases]),
    ...system.rollTypes.flatMap((r) => [r.id, ...r.aliases]),
    ...system.quickRolls.map((q) => q.id),
  ]);
}
const norm = (s) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();

/**
 * Inline text: **bold**, *italic*, ***both***, __underlined__ (a Foxyverse convention: in standard Markdown it means bold) and [type formula|label]
 * roll buttons. onRoll(commandString) is called on click. Formulas are never formatted: the inside of a roll button stays as it is, a
 * text that is a command ("/pdmg 2*3") stays plain, and a "*" touching a letter or digit on its outer side ("2*3", "[fingers]*2") is not
 * an italic mark. Safe: only text nodes and a few known elements are made, never raw HTML.
 */
const INLINE = new RegExp([
  String.raw`\[([\p{L}_]+)\s*([^\]|]*)(?:\|([^\]]*))?\]`,                                       // 1-3 roll button
  String.raw`(?<![\p{L}\p{N}*\]\\])\*\*\*(?=[^\s*])(.+?)(?<=[^\s*])\*\*\*(?![\p{L}\p{N}*])`,     // 4 bold and italic (***x***)
  String.raw`(?<![\p{L}\p{N}\]\\])\*\*(?=\*?[^\s*])(.+?)(?<=[^\s*]\*?)\*\*(?![\p{L}\p{N}*])`,                                              // 5 bold (a closing "**" takes a "*" before it: **a *b***)
  String.raw`(?<![\p{L}\p{N}_])__(?=\S)(.+?)(?<=\S)__(?![\p{L}\p{N}_])`,                       // 6 underline
  String.raw`(?<![\p{L}\p{N}*\]\\])\*(?=[^\s*])(.+?)(?<=[^\s*])\*(?![\p{L}\p{N}*])`,             // 7 italic
].join('|'), 'gu');
export function inline(text, onRoll) {
  text = String(text ?? '');
  if (/^\s*\//.test(text) && !text.includes('\n')) return [text]; // a command: a formula, not prose
  const out = [];
  const re = new RegExp(INLINE.source, 'gu');
  let last = 0, m;
  while ((m = re.exec(text))) {
    if (m.index > last) out.push(text.slice(last, m.index));
    if (m[4] != null) out.push(h('strong', {}, h('em', {}, inline(m[4], onRoll))));
    else if (m[5] != null) out.push(h('strong', {}, inline(m[5], onRoll)));
    else if (m[6] != null) out.push(h('u', {}, inline(m[6], onRoll)));
    else if (m[7] != null) out.push(h('em', {}, inline(m[7], onRoll)));
    else if (knownTypes.has(norm(m[1]))) {
      const cmd = `/${m[1]} ${m[2].trim()}${m[3] ? '|' + m[3].trim() : ''}`.replace(/\s+\|/, '|');
      out.push(h('button', { class: 'inline-roll', type: 'button', title: cmd, onclick: () => onRoll(cmd) }, (m[3] || `${m[1]} ${m[2]}`).trim()));
    } else out.push(m[0]);
    last = m.index + m[0].length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

/**
 * The one block renderer (chat, journal, notes, sheets, rules): "# heading" (up to ###), "- list", "1. numbered list", paragraphs, images
 * ("![text](/uploads/….png)" alone on a line, our own uploads only),
 * and the inline marks of inline(). Shared by every text so that they all render the same way.
 */
export function markdown(text, onRoll) {
  const root = h('div', { class: 'md' });
  let list = null, kind = null;
  for (const block of String(text ?? '').split('\n')) {
    const line = block.trimEnd(), num = /^(\d{1,4})[.)]\s+(.*)$/.exec(line);
    // an image on a line of its own (pass 5 §6.12): only our own uploads, anything else stays text; a click shows it big
    const img = imageLine(line);
    if (img) {
      list = null; kind = null;
      root.append(h('img', { class: 'md-img', src: img.src, alt: img.alt, title: img.alt || null, loading: 'lazy', onclick: (e) => e.currentTarget.classList.toggle('big') }));
      continue;
    }
    if (line.startsWith('- ') || line.startsWith('* ')) {
      if (kind !== 'ul') { root.append((list = h('ul'))); kind = 'ul'; }
      list.append(h('li', {}, inline(line.slice(2), onRoll))); continue;
    }
    if (num) {
      if (kind !== 'ol') { root.append((list = h('ol', Number(num[1]) !== 1 ? { start: num[1] } : {}))); kind = 'ol'; }
      list.append(h('li', {}, inline(num[2], onRoll))); continue;
    }
    list = null; kind = null;
    const head = /^(#{1,3})\s+(.*)$/.exec(line);
    if (head) root.append(h(['h4', 'h5', 'h6'][head[1].length - 1], {}, inline(head[2], onRoll)));
    else if (line.trim()) root.append(h('p', {}, inline(line, onRoll)));
  }
  return root;
}
