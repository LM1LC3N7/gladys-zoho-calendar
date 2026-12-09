# Zoho Calendar

Intégration **non officielle**, sans lien avec Zoho. Elle n'a **jamais été
testée avec un vrai compte Zoho** : les requêtes et les réponses suivent la
documentation officielle (API Zoho Calendar, `zoho.com/calendar/help/api`, et
OAuth Zoho, lues le 2026-12-03) ; les tests tournent contre un Zoho imité.

Les calendriers de votre compte Zoho Calendar apparaissent dans le calendrier de
Gladys et, une fois partagés, peuvent lancer des scènes avec le déclencheur
« Un événement de calendrier arrive ». **Lecture seule** : rien n'est jamais
écrit chez Zoho.

## Ce qu'elle fait

- Chaque utilisateur active l'intégration dans le bloc **Mes calendriers** de
  sa page, avec son propre compte Zoho. Ses calendriers sont d'abord **privés** ;
  partagés, ils sont visibles du foyer et des scènes.
- Toutes les 30 minutes (15 min, 1 h ou 3 h dans les réglages), les calendriers
  propres du compte sont lus (les masqués exclus, 50 au plus, ou seulement les
  noms que vous indiquez), de 30 jours en arrière à 2 mois en avant (1 mois à
  1 an dans les réglages). Les événements répétés arrivent occurrence par
  occurrence.
- Un événement supprimé chez Zoho disparaît de Gladys à la lecture suivante ;
  un calendrier supprimé chez Zoho est supprimé de Gladys après deux lectures
  sans lui.
- Gardés : titre, début, fin, journée entière, lieu, lien vers l'événement chez
  Zoho. Non gardés : description, participants, rappels.

## Connecter votre compte (« Self Client » Zoho)

1. Ouvrez la console API Zoho de votre centre de données :
   `https://api-console.zoho.com` (ou `.eu`, `.in`, `.com.au`, `.jp`,
   `zohocloud.ca`, `.sa`, `.uk` : le domaine de votre page de connexion Zoho).
2. **Get started** → **Self Client** → **Create**. Copiez le **Client ID** et
   le **Client Secret** (onglet « Client Secret »).
3. Onglet **Generate Code** : portée
   `ZohoCalendar.calendar.READ,ZohoCalendar.event.READ`, durée 10 minutes,
   description au choix → **Create**, copiez le code.
4. Dans ces 10 minutes, échangez-le contre un jeton de rafraîchissement, depuis
   n'importe quel ordinateur (remplacez le domaine par le vôtre) :

   ```bash
   HISTCONTROL=ignorespace
   read -rs CLIENT_SECRET   # collez le Client Secret, puis Entrée (rien ne s'affiche)
    curl -X POST https://accounts.zoho.eu/oauth/v2/token \
     -d grant_type=authorization_code \
     -d client_id=VOTRE_CLIENT_ID \
     --data-urlencode "client_secret=$CLIENT_SECRET" \
     -d code=LE_CODE
   ```

   La ligne `curl` commence par une espace exprès : avec
   `HISTCONTROL=ignorespace`, le shell ne la garde pas dans son historique, et
   le secret n'apparaît jamais dans la commande. La réponse contient
   `refresh_token` : il n'expire pas tant que vous ne le révoquez pas. Copiez-le,
   puis effacez l'écran (`clear`) ; ne collez ni la commande ni la réponse dans
   un forum ou un ticket. Si la ligne a atteint votre historique, supprimez-la
   (`history -d NUMÉRO`, puis `history -w`). Si le secret ou le jeton a fuité,
   révoquez le jeton et générez un nouveau Client Secret dans la console API
   Zoho.

5. Dans Gladys, **Mes calendriers** : choisissez le **centre de données**,
   collez le **Client ID**, le **Client Secret** et le **jeton de
   rafraîchissement**, puis **Activer**.

Le Client Secret et le jeton de rafraîchissement sont gardés par Gladys dans sa
base, jamais réaffichés, et envoyés seulement au serveur de comptes du centre de
données choisi (`accounts.zoho.<domaine>/oauth/v2/token`). Le jeton d'accès
qu'ils donnent (valable une heure) reste en mémoire de l'intégration ; rien de
secret n'est écrit dans son volume `/data`, ses journaux ni son statut.

## Réglages (administrateur)

| Réglage              | Choix                               | Par défaut |
| -------------------- | ----------------------------------- | ---------- |
| Lire les calendriers | toutes les 15 min, 30 min, 1 h, 3 h | 30 min     |
| Jours lus à l'avance | 1, 2, 3, 6 mois, 1 an               | 2 mois     |

Zoho répond 31 jours par requête : avec 2 mois en avant, un calendrier coûte 4
requêtes par lecture, plus une pour la liste et, environ une fois par heure, une
pour renouveler le jeton d'accès.

## Statut et erreurs

L'écran de configuration nomme chaque utilisateur et son état. L'intégration est
« connectée » quand au moins un compte a été lu.

- **Zoho a refusé le Client ID, le Client Secret ou le jeton de
  rafraîchissement** : le serveur de jetons a répondu `invalid_code`,
  `invalid_client` ou `invalid_client_secret`. Plus rien n'est envoyé pour ces
  valeurs, même après un redémarrage ; saisissez de nouvelles valeurs (un
  nouveau jeton, ou le bon centre de données). Toute nouvelle valeur est essayée
  tout de suite.
- **Zoho a refusé l'accès** : le jeton d'accès est valide mais l'API Calendar le
  refuse (portée manquante) : générez un nouveau code avec les deux portées.
  Nouvel essai après 15 minutes, puis jusqu'à toutes les heures. Ce n'est jamais
  pris pour des identifiants refusés.
- **Zoho n'a pas renouvelé le jeton d'accès** : Zoho accorde 10 jetons d'accès
  toutes les 10 minutes par jeton de rafraîchissement. L'intégration en demande
  au plus un par minute et par compte et le garde presque une heure ; nouvel
  essai après 10 minutes.
- **En pause** : Zoho a répondu 429 ou une erreur serveur. La pause suit
  `Retry-After` (1 minute à 6 heures), sinon 10 minutes doublées jusqu'à
  6 heures, et survit à un redémarrage. Les événements déjà dans Gladys restent.
- **N'a pas pu être lu** : réseau, délai (20 s) ou réponse illisible ou trop
  grande ; nouvel essai après 5 minutes (ou l'intervalle s'il est plus court).
  Un calendrier illisible garde ses événements et n'arrête pas les autres.
- **Le volume /data ne peut être lu ou écrit** : la date de chaque essai y est
  écrite avant la lecture, pour qu'un redémarrage ne lise jamais avant
  l'intervalle : rien n'est lu tant qu'il ne remarche pas (relu toutes les 10 s).

## Limites

- Une requête Zoho à la fois, espacées de 250 ms ; au plus 25 écritures de
  calendrier par minute vers Gladys.
- 3 000 occurrences par calendrier ; 50 calendriers par utilisateur (Gladys) ;
  20 noms dans le filtre.
- Une heure sans son décalage UTC n'est jamais devinée : l'événement est écarté.
- Les journées entières sont lues par date de calendrier, fin exclue : si Zoho
  écrivait en fait le dernier jour lui-même, un événement de plusieurs jours
  paraîtrait un jour trop court (à vérifier sur un vrai compte).

Zoho et son logo sont des marques de Zoho Corporation Private Limited. Cette intégration est non officielle, sans lien avec Zoho Corporation Private Limited ni approuvée par Zoho Corporation Private Limited.
