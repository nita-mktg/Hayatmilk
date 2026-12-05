# KelEwey — Document de conception

Date : 2026-12-05
Statut : brouillon, en attente d'approbation

## 1. Intention

KelEwey est une application privée destinée à renforcer les liens familiaux d'une
communauté de plusieurs dizaines de milliers de membres répartis dans plusieurs pays.

Son socle est un **arbre généalogique collectif** qui se construit et se vérifie
lui-même : un membre déclare un lien (« je suis le frère de Moussa »), l'application
en déduit toutes les parentés qui en découlent (les enfants de Moussa deviennent ses
neveux, etc.) et demande aux personnes concernées de confirmer.

Autour de l'arbre viendront, dans des versions ultérieures : des annonces, un chat,
et une vitrine des talents et entreprises des membres.

### Critère de réussite (proposition)
Dans un an : une part importante de la communauté est inscrite et reliée dans
l'arbre, et des membres qui ne se connaissaient pas ont pris contact grâce à
l'application.

## 2. Objectifs, non-objectifs, anti-objectifs

**Objectifs (version 1)**
- Inscription validée par une équipe centrale d'administrateurs.
- Profils de membres, avec réglages de visibilité par chacun.
- Arbre généalogique navigable, sur téléphone en priorité.
- Déclaration de liens, déduction automatique des parentés, validation en cascade.
- Fiches pour les personnes sans compte (défunts, enfants, anciens), gérées par des
  proches directs.
- Résolution des conflits par l'équipe centrale.
- Interface en français, arabe (de droite à gauche) et tamasheq (tifinagh).

**Non-objectifs (version 1)** — prévus plus tard, mais pas construits maintenant
- Annonces, chat, vitrine talents/entreprises.
- Applications publiées dans les stores (Android/iPhone).
- Suggestions de liens par intelligence artificielle / détection de doublons
  automatique (au-delà d'un contrôle simple, voir §6.6).

**Anti-objectifs** — ce qui ferait échouer le projet même s'il « fonctionne »
- Un arbre peu fiable, pollué par des liens faux ou des faux profils.
- Une application inutilisable avec une connexion faible ou un téléphone modeste.
- L'exposition d'informations personnelles à des personnes non autorisées.
- Une avalanche de notifications qui pousse les membres à ignorer l'application.
- Une interface où l'arabe ou le tifinagh s'affichent mal.

## 3. Contraintes

- **Échelle** : dizaines de milliers de personnes dans l'arbre, à terme plus de
  100 000 fiches (vivants + défunts).
- **Utilisateurs** : majoritairement sur smartphone (souvent Android d'entrée de
  gamme), connexions parfois lentes ou coûteuses, plusieurs pays.
- **Langues** : français, arabe (RTL), tamasheq en écriture tifinagh. Police
  tifinagh embarquée dans l'application (ne pas dépendre des polices du téléphone).
- **Connexion** : numéro de téléphone + code SMS uniquement (coût SMS par pays à
  prévoir dans le budget).
- **Vie privée** : données familiales sensibles ; contrôle d'accès strict côté
  base de données.

## 4. Approches envisagées

| Approche | Avantages | Inconvénients |
|---|---|---|
| **Supabase + appli web installable** (retenue) | PostgreSQL (requêtes récursives adaptées aux arbres), comptes et SMS intégrés, stockage photos, temps réel pour le futur chat, règles d'accès en base (RLS), auto-hébergeable plus tard | Dépendance à un service tiers au départ |
| Serveur Node.js + PostgreSQL sur mesure | Contrôle total | Beaucoup plus long à construire et maintenir |
| Firebase | Temps réel très simple | Base NoSQL inadaptée aux calculs de parenté sur grand arbre, difficile d'en sortir |

**Choix : Supabase + appli web installable (PWA).** Choisi par le porteur du projet.
Une seule application web, installable sur l'écran d'accueil du téléphone,
utilisable aussi sur ordinateur. Pas de passage par les stores en version 1.

## 5. Décisions prises par le porteur du projet

- Nom : **KelEwey**.
- Langues : français, arabe, tamasheq en **tifinagh**.
- Inscription : **validation par un administrateur**.
- Administrateurs : **une équipe centrale** (pas de découpage par pays ou branche).
- Visibilité : **chacun règle sa visibilité** ; par défaut nom et place dans l'arbre
  visibles par tous les membres validés, le reste selon le choix de chacun.
- Personnes sans compte : créées par un **proche direct** (parent, enfant, frère,
  sœur, conjoint) qui en devient gardien ; un autre proche confirme.
- Conflits : **l'administrateur tranche**.
- Support : **appli web installable**.
- Priorité version 1 : **arbre + liens validés**.
- Technique : **Supabase**.
- Connexion : **téléphone + code SMS**.
- Données existantes : **aucune, on part de zéro** (pas d'outil d'import en version 1).
- Téléphones partagés : **fréquents** ; un même numéro peut porter **plusieurs
  profils** (ex. un père et sa femme).
- Compte personnel : **à partir de 18 ans**. Avant, la personne est une fiche gérée
  par un parent.

### Choix faits par le concepteur (à vérifier par le porteur du projet)

- « Famille proche » = parents, enfants, frères et sœurs, conjoints, grands-parents,
  petits-enfants, oncles et tantes, neveux et nièces, cousins germains — **liens
  confirmés uniquement**.
- Un membre ne déclare que des liens **qui le concernent** ou qui concernent une fiche
  dont il est gardien. Les administrateurs peuvent déclarer n'importe quel lien.
- Seuls les liens **confirmés** comptent pour les calculs de parenté et la visibilité
  « famille proche ».
- Les notifications de l'étape 2 ne vont qu'à la **famille proche** nouvellement
  reliée, pas à tous les parents éloignés.
- Pas de translittération automatique entre écritures en version 1 : chaque personne
  peut avoir son nom dans plusieurs écritures, et la recherche porte sur toutes.
- Hébergement Supabase en **région Europe**, avec export et suppression des données
  personnelles (conformité RGPD pour les membres en Europe).

## 6. Conception

### 6.1 Modèle de données (principe)

On ne stocke que **trois types de liens de base**. Toutes les autres parentés sont
calculées.

- `persons` : une fiche par personne (avec ou sans compte). Nom(s), sexe, date de
  naissance/décès approximatives possibles, photo, statut (vivant/défunt),
  `account_id` si la personne a un compte, `guardian_id` sinon.
- `relationships` : liens de base uniquement
  - `parent_of` (parent → enfant ; biologique par défaut)
  - `spouse_of` (conjoints ; plusieurs conjoints possibles, actuels ou passés)
  - Chaque lien a un statut : `declared` → `confirmed` | `disputed` | `rejected`,
    son auteur, et la liste des confirmations reçues.
- `accounts` : un compte par numéro de téléphone (connexion SMS).
- `profiles` : **un compte peut porter plusieurs profils** (téléphone partagé).
  Chaque profil correspond à une fiche `persons` d'au moins 18 ans, a son propre
  statut d'inscription (`pending`, `approved`, `rejected`, `suspended`), son rôle
  (`member`, `admin`), sa langue préférée et ses réglages de visibilité. À la
  connexion, on choisit son profil (protégé par un code PIN facultatif). Un profil
  peut être déplacé plus tard vers un autre numéro (quand la personne a son propre
  téléphone).
- `declarations` : une déclaration d'un membre (« je suis le frère de Moussa »), qui
  peut produire plusieurs liens de base et fiches « à compléter ». La confirmation et
  le refus portent sur la déclaration entière ; un refus annule tous les liens et
  fiches qu'elle a créés.
- `confirmation_requests` : demandes envoyées aux personnes concernées par un lien
  (déclaré ou déduit), avec état et date.
- `disputes` : conflits ouverts, versions en présence, décision de l'administrateur.
- `audit_log` : historique de toutes les modifications de l'arbre (qui, quoi, quand),
  indispensable pour corriger les erreurs.

### 6.2 Déclarer un lien

Un membre déclare uniquement des liens **qui le concernent** ou qui concernent une
fiche dont il est gardien (les administrateurs peuvent tout déclarer).

Le membre choisit une relation dans une liste lisible (père, mère, fils, fille,
frère, sœur, demi-frère, conjoint, oncle, cousin…) et une personne (membre existant
ou nouvelle fiche).

L'application traduit cette relation en liens de base :
- « frère de X » → mêmes parents. Si les parents ne sont pas dans l'arbre, création
  de fiches parentes **« à compléter »** (placeholders) que les membres pourront
  ensuite identifier ou fusionner.
- « oncle de Y » → frère d'un parent de Y ; l'application demande lequel des parents
  si c'est ambigu.
- Relations éloignées (cousin, etc.) : même principe, l'application pose les
  questions nécessaires pour reconstituer la chaîne de liens de base.

### 6.3 Validation en cascade

1. **Étape 1 : la personne directement concernée confirme.** Pour « je suis le frère
   de Moussa », Moussa (ou le gardien de sa fiche s'il n'a pas de compte) reçoit la
   demande. Tant qu'il n'a pas confirmé, le lien reste `declared` et rien d'autre
   n'est envoyé.
2. **Étape 2 : diffusion des liens déduits.** Une fois confirmé, l'application calcule
   les nouvelles parentés (neveux, nièces, petits-neveux…) et envoie aux personnes
   concernées une notification : « Aghali est votre oncle (frère de votre père
   Moussa). Confirmez-vous ? ».
   Ces notifications ne vont qu'à la **famille proche** nouvellement reliée (voir
   §6.8), pas aux parents éloignés.
3. Ces confirmations de l'étape 2 renforcent la fiabilité affichée du lien mais ne
   sont pas bloquantes : le lien de base est déjà confirmé à l'étape 1.
4. **Refus** à n'importe quelle étape → le lien passe `disputed`, l'auteur est
   prévenu et un conflit est ouvert pour l'équipe centrale.

Affichage selon le statut :
- `declared` : visible en pointillés par l'auteur et la personne concernée seulement ;
  exclu des calculs de parenté.
- `confirmed` : visible par tous, utilisé dans les calculs.
- `disputed` / `rejected` : masqué de l'arbre public et exclu des calculs ; visible
  seulement par les personnes impliquées et les administrateurs.

Anti-avalanche : les demandes de l'étape 2 sont **regroupées** (un seul message
« 3 nouveaux liens de parenté à confirmer ») et limitées en fréquence.

### 6.4 Calcul des parentés

- Seuls les liens `confirmed` sont pris en compte.
- Calcul à la demande via requêtes récursives PostgreSQL sur `parent_of` /
  `spouse_of` (ancêtres communs les plus proches → nom de la relation).
- Fonction « **Quel est notre lien ?** » entre deux membres quelconques (ex. « cousin
  au 2e degré par votre grand-père Ibrahim »). C'est une fonctionnalité phare pour
  des membres qui ne se connaissent pas.
- Profondeur de recherche limitée (ex. 8 générations) pour garder des temps de
  réponse courts.
- Les noms de relations sont traduits dans les trois langues ; la terminologie
  tamasheq de la parenté (qui distingue souvent côté paternel / maternel) devra être
  fournie par la communauté.

### 6.5 Personnes sans compte

- Créées par un proche direct, qui en devient **gardien** (reçoit les demandes de
  confirmation à leur place).
- Un second proche doit confirmer la fiche pour qu'elle passe `confirmed`.
- Si la personne crée plus tard un compte, l'administrateur peut lui **rattacher**
  la fiche existante (elle en reprend alors le contrôle).
- Défunts : fiche marquée comme telle, jamais de compte.
- Mineurs (moins de 18 ans) : toujours des fiches gérées par un parent. À 18 ans,
  l'administrateur peut rattacher la fiche à un nouveau profil (éventuellement sur le
  même numéro que le parent).

### 6.6 Doublons

Risque majeur à cette échelle (même personne créée par deux branches).
Version 1 : à la création d'une fiche, l'application montre les fiches existantes
au nom proche avec les mêmes parents / génération (« Est-ce cette personne ? »).
Les administrateurs disposent d'un outil de **fusion** de deux fiches.

### 6.7 Inscription et administration

- Inscription : numéro de téléphone + code SMS, puis création d'un ou plusieurs
  profils sur ce numéro, chacun avec un formulaire (nom, parents,
  village/fraction, ville et pays de résidence, un membre qui peut le recommander —
  facultatif, pour aider l'administrateur).
- Le compte est `pending` jusqu'à validation par un administrateur : en attente, la
  personne voit seulement un écran d'attente.
- Console d'administration : file des inscriptions, file des conflits, outil de
  fusion, historique, suspension de compte.

### 6.8 Visibilité et vie privée

- Visible par défaut par tous les membres validés : nom, photo de profil (si
  fournie), place dans l'arbre.
- Réglable par chacun : téléphone, date de naissance, ville de résidence, autres
  photos, avec trois niveaux (tous les membres / ma famille proche / personne).
- **Famille proche** = parents, enfants, frères et sœurs, conjoints, grands-parents,
  petits-enfants, oncles et tantes, neveux et nièces, cousins germains, **par liens
  confirmés uniquement** (un lien simplement déclaré ne donne aucun accès).
- Règles appliquées **dans la base** (Row Level Security Supabase), pas seulement
  dans l'interface. La famille proche de chaque personne est **précalculée** dans une
  table mise à jour à chaque confirmation ou annulation de lien, pour que les règles
  d'accès restent rapides sur 100 000 fiches.
- Mineurs (moins de 18 ans) : informations détaillées masquées par défaut, visibles
  seulement par la famille proche, gérées par leur gardien.
- Deux profils sur le même numéro ne voient pas automatiquement les informations
  privées l'un de l'autre au-delà de ce que leurs réglages permettent.
- Personnes non validées : aucun accès aux données.

### 6.9 Arbre : affichage

- Vue centrée sur une personne (soi par défaut) : ascendants au-dessus,
  descendants en dessous, frères/sœurs et conjoints à côté. On navigue en touchant
  une personne pour recentrer l'arbre sur elle.
- Chargement progressif (quelques générations autour de la personne affichée),
  jamais l'arbre entier — indispensable pour 100 000 fiches et des connexions lentes.
- Liens `declared` affichés en pointillés, `confirmed` en trait plein, `disputed`
  signalés.
- Recherche de personne par nom, tolérante aux variantes d'orthographe (recherche
  approximative), portant sur toutes les écritures saisies pour une personne.

### 6.10 Notifications

- Notifications push web (PWA) quand c'est possible, plus un centre de
  notifications dans l'application.
- Limite : sur iPhone, les notifications web ne fonctionnent que si l'application
  est installée sur l'écran d'accueil (iOS 16.4+). L'application doit guider
  l'installation.
- Pas de SMS pour les notifications (coût) : SMS réservé à la connexion.

### 6.11 Langues et affichage

- Trois langues d'interface ; choix au premier lancement, modifiable.
- Arabe : mise en page entièrement inversée (RTL) — prévue dès le départ (propriétés
  CSS logiques).
- Tifinagh : police embarquée (ex. Noto Sans Tifinagh), testée sur Android d'entrée
  de gamme.
- Les noms de personnes peuvent être saisis en plusieurs écritures (latin, arabe,
  tifinagh) ; on affiche celle qui correspond à la langue choisie si disponible.

### 6.12 Performance et connexion faible

- Application légère, mise en cache hors ligne de l'interface et des dernières
  données consultées (lecture seule hors ligne).
- Images compressées et redimensionnées à l'envoi.

### 6.13 Hébergement et conformité

- Supabase en région Europe.
- Écran de consentement à l'inscription ; export et suppression de ses données sur
  demande (le gardien pour les fiches dont il a la charge).
- L'historique (`audit_log`) conserve les modifications ; en cas de suppression d'un
  membre, ses données personnelles y sont anonymisées.

### 6.14 Démarrage à vide

Aucune donnée n'existe au départ : l'arbre ne grandit que si les membres invitent
leurs proches. L'application met donc en avant, après l'inscription :
- « Complétez votre famille » : ajout guidé des parents, frères et sœurs, conjoints,
  enfants ;
- un lien d'invitation à partager (WhatsApp, SMS) pour qu'un proche s'inscrive
  directement rattaché à la bonne fiche « à compléter » (l'inscription reste validée
  par l'équipe centrale).

## 7. Versions suivantes (hors version 1, pour mémoire)

- **Annonces** : naissances, mariages, décès, événements ; ciblage possible par
  branche de l'arbre (« prévenir tous les descendants de… »).
- **Chat** : conversations privées et groupes (famille proche, branche),
  via le temps réel Supabase.
- **Vitrine talents & entreprises** : chaque membre présente ses compétences et
  activités ; recherche par métier/pays ; mise en avant de la parenté (« votre
  cousin Ahmed est plombier à Niamey »).
- **Liens intelligents** : suggestions automatiques (« vous avez peut-être un
  ancêtre commun avec… »), détection avancée des doublons.
- **Applications dans les stores**, en emballant l'appli web.

## 8. Laissé au constructeur

- Choix du framework front (proposition : React + Vite ou Next.js, PWA), de la
  bibliothèque d'affichage de l'arbre et de la bibliothèque de traduction.
- Schéma SQL détaillé, index, fonctions récursives et politiques RLS.
- Choix du fournisseur SMS compatible Supabase (Twilio, MessageBird, Vonage…) selon
  la couverture des pays concernés.
- Stratégie de tests (en particulier sur la traduction relation → liens de base et le
  calcul des parentés, qui doivent être couverts exhaustivement).
- Hébergement de l'appli web (ex. Vercel, Netlify ou serveur propre).
