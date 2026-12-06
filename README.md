# KelEwey

Application web progressive (PWA) d'arbre généalogique familial touareg : React 19, Vite, TypeScript,
react-router, i18next (français, arabe RTL, tamasheq en tifinagh). Backend Supabase (Postgres, Auth,
Storage, Edge Functions) ; migrations dans `supabase/migrations`.

## Installation

Prérequis : Node 22+, [Supabase CLI](https://supabase.com/docs/guides/cli), un projet Supabase en région Europe.

```bash
npm install
cp .env.example .env.local   # puis renseigner les variables ci-dessous
npm run dev
```

## Variables d'environnement

Application web (fichier `.env.local`, ou variables du service d'hébergement au moment du build) :

| Variable | Rôle |
| --- | --- |
| `VITE_SUPABASE_URL` | URL du projet Supabase |
| `VITE_SUPABASE_ANON_KEY` | clé publique (anon) du projet |
| `VITE_VAPID_PUBLIC_KEY` | clé publique VAPID (notifications push) |
| `VITE_AUTH_METHOD` | vide (connexion par SMS) ou `email` (version de test : code reçu par e-mail) |

Fonction Edge `send-push` (secrets Supabase, voir plus bas) : `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`,
`VAPID_SUBJECT` (par exemple `mailto:contact@exemple.org`), `WEBHOOK_SECRET` (secret partagé avec le webhook, voir plus bas). `SUPABASE_URL` et `SUPABASE_SERVICE_ROLE_KEY`
sont fournis par la plateforme.

## Base de données : `supabase db push`

```bash
supabase link --project-ref <ref-du-projet>
supabase db push
```

Les migrations (fondations, liens, parenté, confirmation, visibilité, recherche,
administration, vie privée, invitations, réglages et push, stockage des photos, puis correctifs) s'appliquent
dans l'ordre alphabétique (versions entièrement numériques, seules reconnues par la CLI).
Le bucket privé `photos` (images JPEG, WebP ou PNG de 2 Mio au plus) est créé par la migration
`20261205000012_storage.sql`.

## Connexion par SMS et pays

La connexion se fait uniquement par numéro de téléphone et code SMS (Supabase Auth). Le fournisseur SMS
se configure dans le tableau de bord Supabase, pas dans le code : *Authentication → Sign In / Providers →
Phone*, activer le fournisseur (Twilio, MessageBird, Vonage…) et saisir ses identifiants. Vérifier chez le
fournisseur que l'envoi est autorisé vers les pays proposés à la connexion : Niger (+227), Mali (+223),
Algérie (+213), Libye (+218), Burkina Faso (+226), France (+33), plus « Autre » (numéro complet). Pas de SMS
pour les notifications : seules les notifications push sont utilisées.

### Version de test sans SMS : code par e-mail

Avec `VITE_AUTH_METHOD=email`, l'écran de connexion demande une adresse e-mail et Supabase y envoie un code
à 6 chiffres (*Authentication → Emails* : modèles « Magic Link » et « Confirm signup » contenant
`{{ .Token }}`, longueur du code 6). L'expéditeur intégré de Supabase n'écrit qu'aux adresses des membres de
l'équipe du projet, et quelques fois par heure seulement : pour un test plus large, brancher un SMTP gratuit
(Brevo, Resend…) dans *Authentication → Emails → SMTP Settings*. Dans ce mode, les écrans d'administration
affichent « — » à la place du numéro de téléphone.

## Notifications push (VAPID)

1. Générer une paire de clés : `npx web-push generate-vapid-keys`.
2. Mettre la clé publique dans `VITE_VAPID_PUBLIC_KEY` (build de l'appli) et enregistrer les secrets :

   ```bash
   supabase secrets set VAPID_PUBLIC_KEY=<publique> VAPID_PRIVATE_KEY=<privée> VAPID_SUBJECT=mailto:contact@exemple.org WEBHOOK_SECRET=<longue-chaîne-aléatoire>
   ```
3. Déployer la fonction : `supabase functions deploy send-push --no-verify-jwt`.
4. Créer un *Database Webhook* (tableau de bord → Database → Webhooks) sur la table `public.notifications`,
   événement **Insert** uniquement, type *Supabase Edge Functions*, fonction `send-push`, avec l'en-tête HTTP
   `x-kelewey-webhook-secret: <même valeur que WEBHOOK_SECRET>`. Sans cet en-tête (ou avec une autre valeur),
   la fonction répond 401 : elle est déployée sans vérification JWT et ne doit jamais être appelable
   sans le secret.

La fonction relit la notification en base (elle ne se fie pas au corps de la requête), puis applique la règle
« au plus une push par destinataire toutes les 6 heures » de façon atomique avec la fonction SQL
`kw_claim_push_slot` (réservée à la clé service, elle renseigne `notifications.pushed_at` avant l'envoi ; la
même règle est écrite en TypeScript dans `supabase/functions/_shared/throttle.ts`, `shouldPush`, testée), et
envoie un message court dans la langue du profil. Sur iPhone, les push ne fonctionnent qu'une
fois l'application ajoutée à l'écran d'accueil : les réglages affichent alors le guide d'installation.

## Créer les premiers administrateurs (au moins deux)

Les deux premiers comptes s'inscrivent normalement (connexion par SMS, puis création de leur profil), sur
**deux personnes différentes**. Dans l'éditeur SQL du tableau de bord, les promouvoir tous les deux :

```sql
update profiles
   set role = 'admin', status = 'approved'
 where user_id in (select id from auth.users where phone in ('22790000000', '22790000001'));
```

(`auth.users.phone` est stocké sans le `+`. En version de test par e-mail :
`where user_id in (select id from auth.users where email in ('a@exemple.org', 'b@exemple.org'))`.) Pourquoi deux : personne ne confirme jamais sa propre
déclaration. Au démarrage, un administrateur seul n'a encore aucun proche confirmé dans l'arbre ; ses
déclarations partent vers les autres administrateurs, et sans second administrateur elles resteraient
bloquées. Le second les retrouve dans *Administration → Bloquées* (déclarations en attente que personne ne
peut confirmer, par exemple parce que le destinataire a supprimé son profil) et les confirme ou les rejette.
Les administrateurs valident ensuite les autres inscriptions depuis l'onglet Administration.

## Déploiement de l'application web

```bash
npm run build      # vérifie les types puis produit dist/
```

Servir le dossier `dist/` sur n'importe quel hébergeur statique (Netlify, Vercel, Cloudflare Pages, Nginx…),
en HTTPS (obligatoire pour le service worker et les push), avec une redirection de toutes les routes vers
`/index.html` (application monopage). Définir les variables `VITE_*` au moment du build.

### Version de test sur GitHub Pages

`scripts/deploy-pages.sh` construit l'application pour https://nita-mktg.github.io/Hayatmilk/ (chemin
`/Hayatmilk/`, variables publiques lues dans `netlify.toml`) et la publie sur la branche `gh-pages`
(*Settings → Pages → Deploy from a branch → gh-pages, / (root)*).

## Tests

```bash
npm test            # base de données (Postgres embarqué) et interface
npm run test:db     # seulement la base
npm run test:web    # seulement l'interface
npm run build && npm run test:e2e   # test de fumée Playwright (vite preview, Supabase simulé)
```
