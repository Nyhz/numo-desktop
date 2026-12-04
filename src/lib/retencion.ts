// Si una cuenta retiene el 19 % de los intereses (las de IBAN español lo hacen). Se recuerda por cuenta.
const key = (accountId: string) => `numo.retiene.${accountId}`;
export const withholds = (accountId: string): boolean => localStorage.getItem(key(accountId)) !== "0";
export const setWithholds = (accountId: string, on: boolean): void => localStorage.setItem(key(accountId), on ? "1" : "0");

// Se dijo que los intereses antiguos sin retención están bien así: no se vuelve a proponer recalcularlos.
const REVIEWED = "numo.interesesRevisados";
export const interestsReviewed = (): boolean => localStorage.getItem(REVIEWED) === "1";
export const markInterestsReviewed = (): void => localStorage.setItem(REVIEWED, "1");
