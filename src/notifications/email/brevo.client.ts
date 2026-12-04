import { Injectable, Logger } from "@nestjs/common";
import { PrismaService } from "../../prisma/prisma.service";
import { CONTACT_EMAIL } from "./email-template";

/** Un e-mail prêt à partir, adressé à une seule personne. */
export interface OutgoingEmail {
	to: { email: string; name?: string };
	subject: string;
	html: string;
	text: string;
	/** Les en-têtes en plus de ceux de Brevo (List-Unsubscribe…). */
	headers?: Record<string, string>;
	/** Les étiquettes du message dans les statistiques de Brevo. */
	tags?: string[];
}

/**
 * - `sent` : Brevo l'a accepté ;
 * - `rejected` : Brevo refuse CE message (adresse invalide…) — le renvoyer
 *   n'y changerait rien ;
 * - `retry` : rien n'est parti et la faute n'est pas au message (clé, quota,
 *   panne) — il repartira à la prochaine passe.
 */
export type SendResult = "sent" | "rejected" | "retry";

const DEFAULT_API_URL = "https://api.brevo.com/v3";

const TIMEOUT_MS = 15_000;

/** Après une panne ou un 429, on laisse Brevo respirer. */
const PAUSE_MS = 60 * 60_000;

const capOf = (name: string, fallback: number): number => {
	const value = parseInt(process.env[name] ?? "", 10);
	return Number.isFinite(value) && value >= 0 ? value : fallback;
};

/** Minuit UTC du jour : la clé de `EmailUsage`. */
const utcDay = (date = new Date()): Date =>
	new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));

const nextUtcMidnight = (): number => utcDay().getTime() + 86_400_000;

/** La boîte où partent tous les e-mails pendant la période d'essai. */
export const TEST_RECIPIENT = "syno0+testgamecalendar@proton.me";

/**
 * `TEST_EMAIL` : `1` détourne tous les e-mails vers `TEST_RECIPIENT`, `0` ou
 * absente les envoie à leurs destinataires. Toute autre valeur compte pour
 * `1` : une faute de frappe pendant la période d'essai ne doit pas écrire
 * aux utilisateurs.
 */
export const isTestMode = (value = process.env.TEST_EMAIL): boolean => {
	const flag = (value ?? "").trim();
	return flag !== "" && flag !== "0";
};

/**
 * Le message tel qu'il part en mode essai : contenu, en-têtes et liens
 * inchangés — c'est eux qu'on éprouve —, mais une autre boîte, et l'objet dit
 * à qui il était destiné, puisque tous les comptes y arrivent mêlés.
 * Les liens de désinscription restent ceux du vrai destinataire : les
 * suivre le désinscrit, lui.
 *
 * Un message déjà adressé à la boîte de test (l'essai de /admin) passe tel
 * quel : sinon il prendrait un second préfixe qui ne nomme que la boîte.
 */
export const redirectForTest = (email: OutgoingEmail): OutgoingEmail =>
	email.to.email === TEST_RECIPIENT
		? email
		: {
				...email,
				to: { email: TEST_RECIPIENT, name: email.to.name },
				subject: `[TEST → ${email.to.email}] ${email.subject}`,
				// Pour les trier dans les statistiques de Brevo une fois l'essai fini.
				tags: [...(email.tags ?? []), "test"],
			};

/** L'état de l'envoi, tel que /admin l'affiche avant un e-mail de test. */
export interface EmailStatus {
	configured: boolean;
	testMode: boolean;
	testRecipient: string;
	sender: string;
	sentToday: number;
	dailyCap: number;
	/** ISO ; nul quand rien ne retient la file. */
	pausedUntil: string | null;
}

/**
 * Les codes d'erreur que Brevo documente pour un 400 et qui ne tiennent pas au
 * message mais au compte : les traiter comme un refus marquerait `failed`
 * chaque notification de la journée.
 */
const ACCOUNT_ERRORS = new Set([
	"unauthorized",
	"permission_denied",
	"not_enough_credits",
	"Insufficient credits",
	"Authentication failed",
]);

/**
 * L'envoi d'e-mails transactionnels par Brevo, et rien d'autre.
 *
 * Calqué sur le client RAWG : chaque envoi est compté en base *avant* de
 * partir et refusé au-delà du plafond du jour — l'offre gratuite de Brevo en
 * permet 300 par jour, le plafond interne garde une marge pour les essais.
 * Sans `BREVO_API_KEY`, rien ne part et les notifications restent dans la
 * cloche.
 *
 * La clé n'est jamais journalisée, ni l'adresse du destinataire.
 */
@Injectable()
export class BrevoClient {
	private readonly logger = new Logger(BrevoClient.name);
	private haltedUntil = 0;

	constructor(private readonly prisma: PrismaService) {
		// Au démarrage, pour qu'un coup d'œil au journal dise où partent les
		// e-mails — et qu'une valeur mal tapée ne passe pas inaperçue.
		const flag = (process.env.TEST_EMAIL ?? "").trim();
		if (flag !== "" && flag !== "0" && flag !== "1")
			this.logger.warn(`TEST_EMAIL="${flag}" is neither 0 nor 1: treated as 1`);
		if (isTestMode()) this.logger.warn("TEST_EMAIL: every email goes to the test mailbox");
	}

	/** Les e-mails partent-ils tous vers `TEST_RECIPIENT` ? */
	get testMode(): boolean {
		return isTestMode();
	}

	get dailyCap(): number {
		return capOf("BREVO_DAILY_CAP", 280);
	}

	get configured(): boolean {
		return !!process.env.BREVO_API_KEY;
	}

	get available(): boolean {
		return this.configured && Date.now() >= this.haltedUntil;
	}

	/**
	 * Jusqu'à quand la file est retenue après une erreur ou le plafond. En
	 * mémoire seulement : un redémarrage la relâche — ce qu'on fait de toute
	 * façon après avoir corrigé une clé dans le `.env`.
	 */
	get pausedUntil(): Date | null {
		return this.haltedUntil > Date.now() ? new Date(this.haltedUntil) : null;
	}

	async status(): Promise<EmailStatus> {
		const usage = await this.prisma.emailUsage.findUnique({ where: { day: utcDay() } });
		return {
			configured: this.configured,
			testMode: this.testMode,
			testRecipient: TEST_RECIPIENT,
			sender: this.sender.email,
			sentToday: usage?.sent ?? 0,
			dailyCap: this.dailyCap,
			pausedUntil: this.pausedUntil?.toISOString() ?? null,
		};
	}

	/**
	 * Un « noreply » en expéditeur ne bloque pas les réponses : le `replyTo`
	 * ci-dessous les envoie à une boîte lue. C'est lui qui compte pour les
	 * messageries, et c'est à lui que mène « just reply to this email ».
	 */
	get sender() {
		return {
			email: process.env.MAIL_FROM || "noreply@gamecalendar.app",
			name: process.env.MAIL_FROM_NAME || "GameCalendar",
		};
	}

	/**
	 * Une vraie boîte, lue par quelqu'un : une adresse sans réponse possible
	 * pèse sur la réputation. Pas de variable d'environnement : le pied de
	 * l'e-mail invite à répondre, la réponse doit arriver à l'adresse qu'il
	 * affiche.
	 */
	get replyTo() {
		return { email: CONTACT_EMAIL };
	}

	/**
	 * Le détour du mode essai se fait ici, au dernier moment, et nulle part
	 * ailleurs : la sélection des comptes, l'espacement de 6 h et le passage
	 * des notifications à `sent` restent ceux de la prod. Rien ne repart donc
	 * en rafale quand on repasse `TEST_EMAIL` à 0.
	 */
	async send(original: OutgoingEmail, idempotencyKey?: string): Promise<SendResult> {
		if (!this.available) return "retry";
		if (!(await this.reserve())) return "retry";
		const email = this.testMode ? redirectForTest(original) : original;

		const url = `${(process.env.BREVO_API_URL || DEFAULT_API_URL).replace(/\/+$/, "")}/smtp/email`;
		const headers: Record<string, string> = { ...(email.headers ?? {}) };
		// Présent dans l'exemple de la documentation de Brevo, sans plus de
		// détail : s'il est honoré, un renvoi après un délai dépassé ne double
		// pas le message ; sinon ce n'est qu'un en-tête de plus.
		if (idempotencyKey) headers.IdempotencyKey = idempotencyKey;

		try {
			const response = await fetch(url, {
				method: "POST",
				headers: {
					"api-key": process.env.BREVO_API_KEY,
					accept: "application/json",
					"content-type": "application/json",
				},
				body: JSON.stringify({
					sender: this.sender,
					to: [email.to],
					replyTo: this.replyTo,
					subject: email.subject,
					htmlContent: email.html,
					textContent: email.text,
					headers,
					tags: email.tags,
				}),
				signal: AbortSignal.timeout(TIMEOUT_MS),
			});

			if (response.ok) return "sent";

			const body = (await response.json().catch(() => ({}))) as {
				code?: string;
				message?: string;
			};
			const reason = `${response.status} ${body.code ?? ""} ${body.message ?? ""}`.trim();
			this.logger.warn(`Brevo refused an email: ${reason}`);

			if (response.status === 401 || response.status === 403) {
				// Clé refusée : insister ne changera rien avant qu'on la corrige.
				this.haltedUntil = nextUtcMidnight();
				return "retry";
			}
			if (response.status === 429 || response.status >= 500) {
				this.haltedUntil = Date.now() + PAUSE_MS;
				return "retry";
			}
			if (ACCOUNT_ERRORS.has(body.code ?? "")) {
				this.haltedUntil = nextUtcMidnight();
				return "retry";
			}
			// Un expéditeur pas encore validé chez Brevo fait refuser tous les
			// messages en 400 : c'est la configuration qui est en cause, pas
			// celui-ci, on ne le marque donc pas en échec.
			if (/sender/i.test(body.message ?? "")) {
				this.haltedUntil = Date.now() + PAUSE_MS;
				return "retry";
			}
			return "rejected";
		} catch (error) {
			this.logger.warn(`Brevo unreachable: ${(error as Error).message}`);
			this.haltedUntil = Date.now() + PAUSE_MS;
			return "retry";
		}
	}

	/** Réserve un envoi dans le plafond du jour, ou refuse. */
	private async reserve(): Promise<boolean> {
		const today = utcDay();
		const usage = await this.prisma.emailUsage.findUnique({ where: { day: today } });
		if ((usage?.sent ?? 0) >= this.dailyCap) {
			this.logger.warn(`Email cap reached (${usage?.sent}/${this.dailyCap} today)`);
			this.haltedUntil = nextUtcMidnight();
			return false;
		}
		await this.prisma.emailUsage.upsert({
			where: { day: today },
			create: { day: today, sent: 1 },
			update: { sent: { increment: 1 } },
		});
		return true;
	}
}
