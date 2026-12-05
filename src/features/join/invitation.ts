// Jeton d'invitation reçu par /join/:token, gardé le temps de la connexion et de l'inscription.
const KEY = 'kw.invitation';

export const storeInvitation = (token: string) => sessionStorage.setItem(KEY, token);
export const readInvitation = () => sessionStorage.getItem(KEY);
export const clearInvitation = () => sessionStorage.removeItem(KEY);
