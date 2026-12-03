// -----------------------------------------------------------------------------
// The texts shown in Gladys (configuration screen status, untitled events),
// in English and French. A value typed by a user is never shown back: only
// the name of the field at fault.
// -----------------------------------------------------------------------------

import {
  ACCOUNT_CALENDARS,
  ACCOUNT_CLIENT_ID,
  ACCOUNT_CLIENT_SECRET,
  ACCOUNT_REFRESH,
  ACCOUNT_REGION,
} from './constants.js';

const FIELDS = {
  [ACCOUNT_REGION]: { en: 'data centre', fr: 'centre de données' },
  [ACCOUNT_CLIENT_ID]: { en: 'Client ID', fr: 'Client ID' },
  [ACCOUNT_CLIENT_SECRET]: { en: 'Client Secret', fr: 'Client Secret' },
  [ACCOUNT_REFRESH]: { en: 'refresh token', fr: 'jeton de rafraîchissement' },
  [ACCOUNT_CALENDARS]: { en: 'calendar names', fr: 'noms des calendriers' },
};

const field = (key, lang) => FIELDS[key]?.[lang] ?? key;

export const UNTITLED = { en: '(no title)', fr: '(sans titre)' };
export const untitledFor = (language) => (language === 'fr' ? UNTITLED.fr : UNTITLED.en);

/** One user's state in a few words, `{ en, fr }`. */
export function describe(status) {
  const s = status ?? { kind: 'waiting' };
  switch (s.kind) {
    case 'ok': {
      const parts = {
        en: `${s.calendars} calendar${s.calendars === 1 ? '' : 's'} synced`,
        fr: `${s.calendars} calendrier${s.calendars > 1 ? 's' : ''} synchronisé${s.calendars > 1 ? 's' : ''}`,
      };
      if (s.capped) {
        parts.en += ' (the first 50 only)';
        parts.fr += ' (les 50 premiers seulement)';
      }
      if (s.unreadable) {
        parts.en += `, ${s.unreadable} not read`;
        parts.fr += `, ${s.unreadable} non lu${s.unreadable > 1 ? 's' : ''}`;
      }
      if (s.truncated) {
        parts.en += `, ${s.truncated} cut at 3,000 events`;
        parts.fr += `, ${s.truncated} coupé${s.truncated > 1 ? 's' : ''} à 3 000 événements`;
      }
      if (s.gladys) {
        parts.en += ', Gladys refused a write (tried again at the next sync)';
        parts.fr += ', Gladys a refusé une écriture (réessayée à la prochaine synchronisation)';
      }
      return parts;
    }
    case 'missing':
      return {
        en: `the ${field(s.field, 'en')} is missing`,
        fr: `le champ ${field(s.field, 'fr')} est vide`,
      };
    case 'invalid':
      return {
        en: `the ${field(s.field, 'en')} is not valid`,
        fr: `le champ ${field(s.field, 'fr')} n'est pas valide`,
      };
    case 'refused':
      return {
        en: 'Zoho refused the Client ID, Client Secret or refresh token (or the data centre is not the account one): enter new values',
        fr: 'Zoho a refusé le Client ID, le Client Secret ou le jeton de rafraîchissement (ou le centre de données n’est pas celui du compte) : saisissez de nouvelles valeurs',
      };
    case 'token_limit':
      return {
        en: 'Zoho did not renew the access token (limit of 10 every 10 minutes per refresh token?): tried again later',
        fr: 'Zoho n’a pas renouvelé le jeton d’accès (limite de 10 toutes les 10 minutes par jeton de rafraîchissement ?) : nouvel essai plus tard',
      };
    case 'denied':
      return {
        en: 'Zoho turned the access down: check the scopes ZohoCalendar.calendar.READ and ZohoCalendar.event.READ',
        fr: 'Zoho a refusé l’accès : vérifiez les portées ZohoCalendar.calendar.READ et ZohoCalendar.event.READ',
      };
    case 'paused':
      return {
        en: 'Zoho asked to slow down or is unavailable: paused',
        fr: 'Zoho demande de ralentir ou est indisponible : en pause',
      };
    case 'failed':
      return {
        en: 'Zoho could not be read (network, timeout or unreadable answer): tried again later',
        fr: 'Zoho n’a pas pu être lu (réseau, délai ou réponse illisible) : nouvel essai plus tard',
      };
    case 'storage':
      return {
        en: 'the /data volume cannot be read or written: nothing read',
        fr: 'le volume /data ne peut être lu ou écrit : rien n’est lu',
      };
    case 'gladys':
      return {
        en: 'Gladys refused a write: tried again at the next sync',
        fr: 'Gladys a refusé une écriture : réessayée à la prochaine synchronisation',
      };
    default:
      return { en: 'waiting for the first read', fr: 'en attente de la première lecture' };
  }
}

export const MESSAGES = {
  noAccount: {
    en: 'No user has enabled Zoho Calendar yet (block "My calendars").',
    fr: 'Aucun utilisateur n’a encore activé Zoho Calendar (bloc « Mes calendriers »).',
  },
  config: {
    en: 'Configuration not read from Gladys: tried again.',
    fr: 'Configuration non lue depuis Gladys : nouvel essai.',
  },
  accounts: {
    en: 'The calendar accounts were not read from Gladys: tried again.',
    fr: 'Les comptes d’agenda n’ont pas été lus depuis Gladys : nouvel essai.',
  },
};
