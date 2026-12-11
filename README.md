# Lekki (backend)

API de Lekki : NestJS + PostgreSQL + Prisma.

## Installation

1. Installer PostgreSQL et créer une base `lekki`.
2. Copier `.env.example` vers `.env` et remplir les valeurs (surtout `JWT_SECRET` et le compte admin).
3. Lancer :

```bash
npm install
npx prisma migrate dev --name init   # crée les tables
npm run seed                         # contenus de départ, règles par défaut, compte admin
npm run start:dev                    # http://localhost:3000/api
```

## Routes

| Méthode | Route | Accès | Rôle |
|---|---|---|---|
| POST | /api/auth/register | public | Créer un compte parent |
| POST | /api/auth/login | public | Connexion, renvoie un jeton |
| GET | /api/auth/me | parent | Compte connecté |
| GET / POST | /api/children | parent | Lister / créer les profils enfants |
| PATCH / DELETE | /api/children/:id | parent | Modifier / supprimer un profil et toutes ses données |
| GET | /api/children/:id/progress | parent | Progression (même format que le frontend) + essais « Parler » restants |
| POST | /api/children/:id/events | parent | Enregistrer `answer`, `lesson`, `speak` ou `minute` |
| GET / PATCH | /api/settings | parent | Temps max par jour, bilan du dimanche |
| POST | /api/settings/pin, /api/settings/pin/verify | parent | Créer et vérifier le code PIN |
| GET | /api/rules | public | Tarifs et limites gratuites |
| PUT | /api/admin/rules | admin | Modifier tarifs et limites |
| GET | /api/content | public | Thèmes et mots |
| PUT / DELETE | /api/admin/themes/:id, /api/admin/words/:id | admin | Gérer les contenus |
| GET | /api/admin/stats | admin | Familles, enfants actifs, abonnés, revenus, derniers paiements |
| GET | /api/subscription | parent | Statut : essai, abonné, gratuit |
| POST | /api/payments/checkout | parent | Démarre un paiement (formule + Wave / Orange Money / carte) |
| POST | /api/payments/ipn | PayTech | Confirmation de paiement envoyée par PayTech |
| POST | /api/payments/:id/test-confirm | parent | Mode test uniquement : simule un paiement réussi |

## Choix importants

- **Protection des mineurs** : seul le parent a un compte. L'enfant n'a qu'un prénom, un âge et un avatar. Supprimer un profil efface toutes ses données.
- **La limite « Parler » est vérifiée par le serveur** : l'appli ne peut pas la contourner. Elle suit les règles de l'admin (par jour ou au total) et saute pour les familles abonnées.
- **Mots de passe et code PIN** sont hachés (bcrypt), jamais stockés en clair.
- **Essai gratuit** : à l'inscription, chaque famille reçoit l'essai complet (durée réglée dans l'admin).

## Paiement (PayTech)

- Tout ce qui dépend de PayTech est dans `src/payments/paytech.ts`.
- **Sans clés** (`PAYTECH_API_KEY` vide) : mode test, le paiement est simulé, aucun argent n'est débité.
- **Avec clés** : l'API demande un lien de paiement à PayTech, le parent paie, puis PayTech prévient le serveur (`/api/payments/ipn`).
  Le serveur vérifie la signature (SHA-256 des clés) avant d'activer l'abonnement.
- `PUBLIC_API_URL` doit être une adresse joignable depuis internet pour recevoir la confirmation (en local : un tunnel comme ngrok).
- **À vérifier avant la mise en production** : l'adresse de l'API et les noms des champs dans la documentation de ton compte PayTech.
  Commence avec `PAYTECH_ENV="test"`.
- Pas de renouvellement automatique : le parent repaie à la fin de sa période.
