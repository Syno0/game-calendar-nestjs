import { createHmac, timingSafeEqual } from "crypto";

/**
 * Les jetons des liens de désinscription.
 *
 * Sans état : `<utilisateur>.<portée>.<signature>`, la portée valant `all` ou
 * l'identifiant IGDB d'un jeu. Rien en base — un lien vaut tant que la clé ne
 * change pas, et c'est voulu : un e-mail retrouvé six mois plus tard doit
 * encore permettre de se désinscrire, sans connexion. Le lien ne donne que ce
 * pouvoir-là (couper ou rétablir des e-mails), jamais l'accès au compte.
 *
 * La clé est dérivée de `JWT_KEY` plutôt que d'en être une copie : un jeton de
 * désinscription ne doit jamais pouvoir passer pour une signature de JWT, ni
 * l'inverse. Changer `JWT_KEY` invalide tous les liens déjà envoyés — la page
 * de désinscription renvoie alors vers les réglages de la page des favoris.
 */

export type UnsubscribeScope = "all" | number;

export interface UnsubscribeToken {
	userId: string;
	scope: UnsubscribeScope;
}

/** 16 octets : impossible à deviner, assez court pour une URL lisible. */
const SIGNATURE_BYTES = 16;

/** Un cuid, `all` ou un entier, une signature base64url : rien d'autre ne passe. */
const TOKEN_PATTERN = /^([a-z0-9]{1,40})\.(all|[1-9][0-9]{0,9})\.([A-Za-z0-9_-]{22})$/;

const keyOf = (secret: string): Buffer =>
	createHmac("sha256", secret).update("gc:email-unsubscribe:v1").digest();

const sign = (secret: string, userId: string, scope: string): string =>
	createHmac("sha256", keyOf(secret))
		.update(`${userId}.${scope}`)
		.digest()
		.subarray(0, SIGNATURE_BYTES)
		.toString("base64url");

export const unsubscribeToken = (
	userId: string,
	scope: UnsubscribeScope,
	secret = process.env.JWT_KEY ?? ""
): string => {
	const part = String(scope);
	return `${userId}.${part}.${sign(secret, userId, part)}`;
};

/** Le jeton décodé, ou `null` s'il est mal formé ou mal signé. */
export const readUnsubscribeToken = (
	token: string,
	secret = process.env.JWT_KEY ?? ""
): UnsubscribeToken | null => {
	// Sans clé, toutes les signatures se ressembleraient : on refuse tout.
	if (!secret) return null;
	const match = TOKEN_PATTERN.exec(token ?? "");
	if (!match) return null;

	const [, userId, scope, signature] = match;
	const expected = Buffer.from(sign(secret, userId, scope));
	const given = Buffer.from(signature);
	if (expected.length !== given.length || !timingSafeEqual(expected, given)) return null;

	return { userId, scope: scope === "all" ? "all" : Number(scope) };
};
