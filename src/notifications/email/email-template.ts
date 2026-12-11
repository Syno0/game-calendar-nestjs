/**
 * Le gabarit de l'e-mail d'alerte : une fonction pure, des notifications vers
 * un sujet, un HTML et un texte brut.
 *
 * Écrit pour arriver en boîte de réception plutôt qu'en indésirables, ce qui
 * dicte presque toute la forme :
 *  - un tableau de 600 px et des styles en ligne : Outlook et Gmail ignorent
 *    la mise en page moderne et une partie des feuilles de style ;
 *  - une version texte complète, à côté du HTML : un message HTML seul est
 *    un signal de spam à lui tout seul ;
 *  - du texte d'abord, peu d'images (le logo et les jaquettes), toutes avec
 *    un `alt` et des dimensions — beaucoup de messageries les bloquent ;
 *  - un sujet sobre, sans majuscules criardes, point d'exclamation ni emoji ;
 *  - un lien de désinscription visible en pied, en plus de l'en-tête
 *    `List-Unsubscribe` que pose l'expéditeur, et un pour chaque jeu.
 *
 * Les phrases reprennent celles de la cloche (`present` dans
 * NotificationBell.tsx) : un e-mail qui dirait autre chose que la cloche
 * ferait douter des deux. Elles sont calculées au moment de l'envoi — « Out in
 * 3 days » est vrai le jour où le message part.
 */

export interface EmailItem {
	igdbGameId: number;
	gameName: string;
	coverUrl: string | null;
	type: string;
	data: Record<string, unknown>;
}

export interface EmailContext {
	/** L'origine du site, sans barre finale : `https://gamecalendar.app`. */
	siteUrl: string;
	unsubscribeAllUrl: string;
	unsubscribeGameUrl: (igdbGameId: number) => string;
	/** Le tout premier e-mail du compte se présente avant de parler des jeux. */
	firstEmail: boolean;
	now: Date;
}

export interface RenderedEmail {
	subject: string;
	preheader: string;
	html: string;
	text: string;
}

/**
 * Au-delà, le message devient une liste qu'on ne lit plus ; le reste est
 * résumé d'une ligne, et la cloche garde le détail.
 */
export const MAX_EMAIL_ITEMS = 20;

/**
 * Toujours le logo de la production, même en local : la messagerie qui ouvre
 * l'e-mail ne voit pas `localhost`.
 */
const LOGO_URL = "https://gamecalendar.app/logo_withoutbg_400x400.png";

/**
 * L'adresse de contact du site, celle des pages légales (`LEGAL.contactEmail`
 * côté front) : elles bougent ensemble. Écrite dans le pied de l'e-mail et
 * posée en `Reply-To` (`BrevoClient`) — une vraie boîte, lue par quelqu'un.
 */
export const CONTACT_EMAIL = "contact@gamecalendar.app";

const DAY_MS = 86400 * 1000;

const MONTHS = [
	"January",
	"February",
	"March",
	"April",
	"May",
	"June",
	"July",
	"August",
	"September",
	"October",
	"November",
	"December",
];

/**
 * « 14/05/2027 » devient « 14 May 2027 » : le libellé du site se lit à l'envers
 * aux États-Unis, et un e-mail n'a pas la carte du calendrier à côté pour
 * lever le doute. Les libellés imprécis (« May 2027 », « Q2 2027 ») restent tels
 * quels.
 */
export const readableLabel = (label: unknown): string | null => {
	if (typeof label !== "string" || !label) return null;
	const match = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(label);
	if (!match) return label;
	const [, day, month, year] = match;
	const name = MONTHS[Number(month) - 1];
	return name ? `${Number(day)} ${name} ${year}` : label;
};

/** Le palier de Metacritic et l'état d'une sortie, en couleurs de pastille. */
const TONES = {
	good: { bg: "#DCFCE7", fg: "#166534" },
	warn: { bg: "#FEF3C7", fg: "#92400E" },
	bad: { bg: "#FEE2E2", fg: "#991B1B" },
	info: { bg: "#EDE9FE", fg: "#5B21B6" },
	soon: { bg: "#CFFAFE", fg: "#155E75" },
	neutral: { bg: "#F4F4F5", fg: "#3F3F46" },
} as const;

type Tone = keyof typeof TONES;

export interface ItemDescription {
	tone: Tone;
	/** La pastille : « Delayed », « Out in 3 days »… */
	title: string;
	detail: string | null;
	/** Le sujet quand le message ne porte que cette notification. */
	subject: string;
}

/**
 * Jours entre aujourd'hui (UTC) et une date de sortie. `releaseAt` est minuit
 * UTC du jour annoncé : on compare des jours de calendrier, pas des instants.
 */
const daysUntil = (releaseAt: unknown, now: Date): number | null => {
	if (typeof releaseAt !== "string") return null;
	const release = Date.parse(releaseAt);
	if (Number.isNaN(release)) return null;
	const today = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
	return Math.floor(release / DAY_MS) - today / DAY_MS;
};

const change = (from: string | null, to: string | null) => `${from ?? "TBA"} → ${to ?? "TBA"}`;

export const describe = (item: EmailItem, now: Date): ItemDescription => {
	const { data } = item;
	const name = item.gameName;
	const from = readableLabel(data.from);
	const to = readableLabel(data.to);
	const date = readableLabel(data.date);

	switch (item.type) {
		case "date_changed": {
			const days = daysUntil(data.releaseAt, now);
			const alreadyOut =
				days !== null && days < 0 && (data.kind === "announced" || data.kind === "moved_up");
			if (alreadyOut)
				return {
					tone: "good",
					title: "Already out",
					detail:
						data.kind === "moved_up" ? `Earlier than planned: ${change(from, to)}` : `Since ${to}`,
					subject: `${name} is already out`,
				};

			switch (data.kind) {
				case "delayed":
					return {
						tone: "warn",
						title: "Delayed",
						detail: change(from, to),
						subject: `${name} has been delayed to ${to ?? "a later date"}`,
					};
				case "moved_up":
					return {
						tone: "good",
						title: "Moved up",
						detail: change(from, to),
						subject: `${name} is coming earlier: ${to}`,
					};
				case "confirmed":
					return data.toPrecision === "day"
						? {
								tone: "info",
								title: "Release date confirmed",
								detail: change(from, to),
								subject: `${name} release date confirmed: ${to}`,
							}
						: {
								tone: "info",
								title: "Release window narrowed",
								detail: change(from, to),
								subject: `${name} is now expected ${to}`,
							};
				case "announced":
					return {
						tone: "info",
						title: "Release date announced",
						detail: to,
						subject: `${name} release date announced: ${to}`,
					};
				case "tba":
					return {
						tone: "warn",
						title: "Release date withdrawn",
						detail: from ? `Was ${from}, now TBA` : "Now TBA",
						subject: `${name} no longer has a release date`,
					};
				default:
					return {
						tone: "neutral",
						title: "Release date changed",
						detail: change(from, to),
						subject: `${name} release date changed: ${to ?? "TBA"}`,
					};
			}
		}
		case "release_soon": {
			const days = daysUntil(data.releaseAt, now);
			const when =
				days === null || days < 0
					? null
					: days === 0
						? "today"
						: days === 1
							? "tomorrow"
							: `in ${days} days`;
			return {
				tone: "soon",
				title: when ? `Out ${when}` : "Released",
				detail: date,
				subject: when ? `${name} is out ${when}` : `${name} is out`,
			};
		}
		case "released": {
			const days = daysUntil(data.releaseAt, now);
			return {
				tone: "good",
				title: days === 0 ? "Out today" : "Out now",
				detail: from ? `Earlier than planned (was ${from})` : date,
				subject: days === 0 ? `${name} is out today` : `${name} is out now`,
			};
		}
		case "cancelled":
			return {
				tone: "bad",
				title: "Cancelled",
				detail: from ? `Was planned for ${from}` : null,
				subject: `${name} has been cancelled`,
			};
		case "metascore": {
			const score = typeof data.score === "number" ? data.score : 0;
			return {
				// Les seuils de Metacritic eux-mêmes : vert, jaune, rouge.
				tone: score >= 75 ? "good" : score >= 50 ? "warn" : "bad",
				title: `Metascore ${score}`,
				detail: "The first critic reviews are in",
				subject: `${name} gets a Metascore of ${score}`,
			};
		}
		default:
			return { tone: "neutral", title: "Update", detail: null, subject: `News about ${name}` };
	}
};

/**
 * L'ordre du message : ce qui se joue aujourd'hui d'abord, la critique en
 * dernier. À rang égal, l'ordre reçu (le plus ancien d'abord) est gardé.
 */
const TYPE_RANK: Record<string, number> = {
	released: 0,
	release_soon: 1,
	cancelled: 2,
	date_changed: 3,
	metascore: 4,
};

/**
 * Les notifications qui restent dans la cloche sans partir par e-mail, par
 * choix (04/12/2026) :
 *  - la première note Metacritic : une note ne vaut pas qu'on écrive à
 *    quelqu'un ;
 *  - ce que les règles marquent `bellOnly` (notification-rules.ts) : ce qui
 *    ne tient qu'à un 31 décembre au jour près, presque toujours une année
 *    déguisée — « 31/12/2027 » devenu « 2027 », « Out in 3 days » le 28/12.
 * `NotificationMailer.dispatch` les passe à `skipped`, et les e-mails d'essai
 * les retirent aussi, pour montrer le vrai.
 */
const BELL_ONLY = new Set(["metascore"]);

export const sentByEmail = (notification: { type: string; data: unknown }): boolean =>
	!BELL_ONLY.has(notification.type) &&
	(notification.data as { bellOnly?: unknown } | null)?.bellOnly !== true;

/**
 * Ce qu'un « Out today » rend inutile dans le même message : les autres
 * nouvelles de date du même jeu restées en attente — un « Out tomorrow » d'hier
 * retenu par l'écart de 6 h, qui partirait aujourd'hui en « Out today », ou la
 * date confirmée la veille. La sortie dit tout ; la cloche, elle, les garde.
 */
export const supersededByRelease = <T extends { igdbGameId: number; type: string }>(
	items: T[]
): T[] => {
	const released = new Set(
		items.filter((item) => item.type === "released").map((item) => item.igdbGameId)
	);
	return items.filter(
		(item) =>
			(item.type === "release_soon" || item.type === "date_changed") &&
			released.has(item.igdbGameId)
	);
};

export const orderItems = <T extends { type: string }>(items: T[]): T[] =>
	items
		.map((item, index) => ({ item, index }))
		.sort(
			(a, b) =>
				(TYPE_RANK[a.item.type] ?? 9) - (TYPE_RANK[b.item.type] ?? 9) || a.index - b.index
		)
		.map(({ item }) => item);

/** Les noms distincts, dans l'ordre du message. */
const distinctNames = (items: EmailItem[]): string[] => [
	...new Set(items.map((item) => item.gameName)),
];

export const subjectOf = (items: EmailItem[], now: Date): string => {
	if (items.length === 1) return describe(items[0], now).subject;
	const names = distinctNames(items);
	// Deux nouvelles du même jeu (une date et sa sortie imminente) : le sujet
	// parle du jeu, pas du nombre de lignes.
	if (names.length === 1) return `Updates on ${names[0]}`;
	if (names.length === 2) return `Updates on ${names[0]} and ${names[1]}`;
	if (names.length === 3) return `Updates on ${names[0]}, ${names[1]} and ${names[2]}`;
	return `Updates on ${names[0]}, ${names[1]} and ${names.length - 2} more games`;
};

const escapeHtml = (value: string): string =>
	value
		.replace(/&/g, "&amp;")
		.replace(/</g, "&lt;")
		.replace(/>/g, "&gt;")
		.replace(/"/g, "&quot;")
		.replace(/'/g, "&#39;");

/** IGDB sert des URL sans protocole, et la jaquette en grand : la vignette suffit. */
const coverOf = (url: string | null): string | null => {
	if (!url) return null;
	const absolute = url.startsWith("//") ? `https:${url}` : url;
	return absolute.replace("t_cover_big", "t_cover_small");
};

const FONT =
	"-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif";

const ACCENT = "#7C3AED";

export const renderAlertEmail = (rawItems: EmailItem[], context: EmailContext): RenderedEmail => {
	const ordered = orderItems(rawItems);
	const items = ordered.slice(0, MAX_EMAIL_ITEMS);
	const overflow = ordered.length - items.length;
	const { siteUrl, now } = context;

	const gameUrl = (id: number) => `${siteUrl}/?game=${id}`;
	const favoritesUrl = `${siteUrl}/favorites`;
	const legalUrl = `${siteUrl}/legal`;

	const subject = subjectOf(ordered, now);
	const described = items.map((item) => ({ item, description: describe(item, now) }));

	// Le texte que les messageries affichent après le sujet. Sans lui, elles
	// piochent le début du corps — ici le texte alternatif du logo.
	const preheader = described
		.slice(0, 3)
		.map(({ item, description }) =>
			[item.gameName, description.title, description.detail].filter(Boolean).join(" · ")
		)
		.join(" — ");

	const heading =
		ordered.length === 1 ? "News about a game you track" : "News about games you track";

	const intro = context.firstEmail
		? "This is your first email alert from GameCalendar. We write when something changes on a game you track: a new release date, a delay, a release, a cancellation. You can turn these emails off at any time, for one game or for all of them, with the links at the bottom."
		: null;

	// ─── HTML ─────────────────────────────────────────────────────────────────

	const itemRows = described
		.map(({ item, description }, index) => {
			const tone = TONES[description.tone];
			const cover = coverOf(item.coverUrl);
			const name = escapeHtml(item.gameName);
			const coverCell = cover
				? `<a href="${escapeHtml(gameUrl(item.igdbGameId))}" style="text-decoration:none;"><img src="${escapeHtml(cover)}" width="56" height="75" alt="${name}" style="display:block;width:56px;height:75px;border-radius:8px;object-fit:cover;border:0;background:#E4E4E7;"></a>`
				: `<div style="width:56px;height:75px;border-radius:8px;background:#E4E4E7;"></div>`;
			const border = index === 0 ? "" : "border-top:1px solid #E4E4E7;";
			return `
<tr>
	<td class="gc-divider" style="${border}padding:18px 0;">
		<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
			<tr>
				<td width="56" valign="top" style="width:56px;padding-right:16px;">${coverCell}</td>
				<td valign="top" style="font-family:${FONT};">
					<span style="display:inline-block;padding:3px 10px;border-radius:999px;background:${tone.bg};color:${tone.fg};font-size:12px;font-weight:600;line-height:18px;">${escapeHtml(description.title)}</span>
					<div style="margin-top:6px;font-size:16px;line-height:22px;font-weight:700;">
						<a class="gc-text" href="${escapeHtml(gameUrl(item.igdbGameId))}" style="color:#18181B;text-decoration:none;">${name}</a>
					</div>
					${
						description.detail
							? `<div class="gc-muted" style="margin-top:2px;font-size:14px;line-height:20px;color:#52525B;">${escapeHtml(description.detail)}</div>`
							: ""
					}
					<div style="margin-top:8px;font-size:12px;line-height:16px;">
						<a class="gc-muted" href="${escapeHtml(context.unsubscribeGameUrl(item.igdbGameId))}" style="color:#71717A;text-decoration:underline;">Stop emails for this game</a>
					</div>
				</td>
			</tr>
		</table>
	</td>
</tr>`;
		})
		.join("");

	const overflowRow =
		overflow > 0
			? `
<tr>
	<td class="gc-divider gc-muted" style="border-top:1px solid #E4E4E7;padding:16px 0 4px;font-family:${FONT};font-size:14px;line-height:20px;color:#52525B;">
		And ${overflow} more ${overflow === 1 ? "update" : "updates"}: the bell on GameCalendar has them all.
	</td>
</tr>`
			: "";

	const html = `<!DOCTYPE html>
<html lang="en" xmlns="http://www.w3.org/1999/xhtml">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="X-UA-Compatible" content="IE=edge">
<meta name="color-scheme" content="light dark">
<meta name="supported-color-schemes" content="light dark">
<title>${escapeHtml(subject)}</title>
<style>
	body { margin:0; padding:0; width:100% !important; -webkit-text-size-adjust:100%; -ms-text-size-adjust:100%; }
	img { -ms-interpolation-mode:bicubic; }
	a { text-decoration:none; }
	@media only screen and (max-width:620px) {
		.gc-container { width:100% !important; }
		.gc-pad { padding:22px 18px !important; }
	}
	@media (prefers-color-scheme: dark) {
		.gc-bg { background:#18181B !important; }
		.gc-card { background:#27272A !important; border-color:#3F3F46 !important; }
		.gc-text { color:#F4F4F5 !important; }
		.gc-muted { color:#A1A1AA !important; }
		.gc-divider { border-color:#3F3F46 !important; }
	}
</style>
</head>
<body class="gc-bg" style="margin:0;padding:0;background:#F4F4F5;">
<div style="display:none;max-height:0;overflow:hidden;opacity:0;mso-hide:all;font-size:1px;line-height:1px;color:#F4F4F5;">${escapeHtml(preheader)}&#8203;&#847;&#8203;&#847;&#8203;&#847;&#8203;&#847;&#8203;&#847;&#8203;&#847;</div>
<table role="presentation" class="gc-bg" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:#F4F4F5;">
	<tr>
		<td align="center" style="padding:28px 12px;">
			<table role="presentation" class="gc-container" width="600" cellpadding="0" cellspacing="0" border="0" style="width:600px;max-width:600px;">
				<tr>
					<td style="padding:0 4px 18px;">
						<a href="${escapeHtml(siteUrl)}" style="text-decoration:none;">
							<table role="presentation" cellpadding="0" cellspacing="0" border="0">
								<tr>
									<td style="padding-right:10px;"><img src="${LOGO_URL}" width="40" height="40" alt="GameCalendar" style="display:block;width:40px;height:40px;border:0;"></td>
									<td class="gc-text" style="font-family:${FONT};font-size:20px;line-height:24px;font-weight:800;color:#18181B;letter-spacing:-0.2px;">Game<span style="color:${ACCENT};">Calendar</span></td>
								</tr>
							</table>
						</a>
					</td>
				</tr>
				<tr>
					<td class="gc-card gc-pad" style="background:#FFFFFF;border:1px solid #E4E4E7;border-radius:16px;padding:30px 32px;">
						<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
							<tr>
								<td class="gc-text" style="font-family:${FONT};font-size:22px;line-height:28px;font-weight:800;color:#18181B;padding-bottom:6px;">${escapeHtml(heading)}</td>
							</tr>
							${
								intro
									? `<tr><td class="gc-muted" style="font-family:${FONT};font-size:14px;line-height:21px;color:#52525B;padding:6px 0 10px;">${escapeHtml(intro)}</td></tr>`
									: ""
							}
							${itemRows}
							${overflowRow}
							<tr>
								<td align="left" style="padding-top:22px;">
									<table role="presentation" cellpadding="0" cellspacing="0" border="0">
										<tr>
											<td style="border-radius:10px;background:${ACCENT};">
												<a href="${escapeHtml(favoritesUrl)}" style="display:inline-block;padding:12px 22px;font-family:${FONT};font-size:15px;font-weight:700;line-height:20px;color:#FFFFFF;text-decoration:none;border-radius:10px;">See my tracked games</a>
											</td>
										</tr>
									</table>
								</td>
							</tr>
						</table>
					</td>
				</tr>
				<tr>
					<td class="gc-muted" style="padding:22px 8px 0;font-family:${FONT};font-size:12px;line-height:18px;color:#71717A;text-align:center;">
						You receive this email because you track these games on GameCalendar with email alerts on.<br>
						Questions? Write to <a class="gc-muted" href="mailto:${CONTACT_EMAIL}" style="color:#71717A;text-decoration:underline;">${CONTACT_EMAIL}</a>, or just reply to this email.<br>
						<a class="gc-muted" href="${escapeHtml(favoritesUrl)}" style="color:#71717A;text-decoration:underline;">Manage email alerts</a>
						&nbsp;·&nbsp;
						<a class="gc-muted" href="${escapeHtml(context.unsubscribeAllUrl)}" style="color:#71717A;text-decoration:underline;">Unsubscribe from all emails</a>
						&nbsp;·&nbsp;
						<a class="gc-muted" href="${escapeHtml(legalUrl)}" style="color:#71717A;text-decoration:underline;">Legal notice</a>
					</td>
				</tr>
			</table>
		</td>
	</tr>
</table>
</body>
</html>`;

	// ─── Texte brut ───────────────────────────────────────────────────────────

	const textItems = described
		.map(({ item, description }) =>
			[
				`${item.gameName} — ${description.title}`,
				description.detail,
				gameUrl(item.igdbGameId),
				`Stop emails for this game: ${context.unsubscribeGameUrl(item.igdbGameId)}`,
			]
				.filter(Boolean)
				.join("\n")
		)
		.join("\n\n");

	const text = [
		heading,
		intro,
		textItems,
		overflow > 0
			? `And ${overflow} more ${overflow === 1 ? "update" : "updates"}: the bell on GameCalendar has them all.`
			: null,
		`See my tracked games: ${favoritesUrl}`,
		[
			"--",
			"You receive this email because you track these games on GameCalendar with email alerts on.",
			`Questions? Write to ${CONTACT_EMAIL}, or just reply to this email.`,
			`Manage email alerts: ${favoritesUrl}`,
			`Unsubscribe from all emails: ${context.unsubscribeAllUrl}`,
			`Legal notice: ${legalUrl}`,
		].join("\n"),
	]
		.filter(Boolean)
		.join("\n\n");

	return { subject, preheader, html, text };
};
