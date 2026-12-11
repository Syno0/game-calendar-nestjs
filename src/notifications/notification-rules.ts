import { DatePrecision, datePrecisionRank } from "../app.service";

/**
 * Ce que la passe retient d'un jeu, tel que l'utilisateur le voit : les champs
 * du payload (`release_at`, `date_precision`, `date_label`…), pas les lignes
 * IGDB. C'est exactement ce que la page des favoris affiche — une notification
 * qui annoncerait une date que la carte ne montre pas ferait douter des deux.
 */
export interface GameSnapshot {
	releaseAt: Date | null;
	precision: DatePrecision | null;
	label: string | null;
	status: string | null;
	metacritic: number | null;
}

export type NotificationType =
	| "date_changed"
	| "release_soon"
	| "released"
	| "cancelled"
	| "metascore";

export type DateChangeKind =
	/** La date recule. */
	| "delayed"
	/** La date avance. */
	| "moved_up"
	/** La période se resserre et la nouvelle date y tombe : « Q2 2027 » → « 14/05/2027 ». */
	| "confirmed"
	/** Le jeu n'avait pas de date, il en a une. */
	| "announced"
	/** Le jeu avait une date, il n'en a plus. */
	| "tba"
	/** Une date moins précise qui contient l'ancienne : ni retard ni avance. */
	| "changed";

export interface NotificationDraft {
	type: NotificationType;
	data: Record<string, unknown>;
	dedupeKey: string;
}

const DAY_MS = 86400 * 1000;

/** Sous ce délai, une sortie est « imminente ». */
export const RELEASE_SOON_DAYS = 7;

/**
 * Au-delà, une note qui apparaît ne dit plus rien de neuf : c'est un vieux jeu
 * que RAWG vient seulement de rapprocher, pas une sortie dont la critique tombe.
 */
const METASCORE_WINDOW_DAYS = 180;

const utcDay = (date: Date): number =>
	Math.floor(date.getTime() / DAY_MS);

const isoDay = (date: Date): string => date.toISOString().slice(0, 10);

/**
 * Un TBD n'est pas une date : IGDB lui donne un timestamp de convenance (le
 * 31 décembre d'une année quelconque), qu'il ne faut ni comparer ni annoncer.
 */
const hasDate = (snapshot: GameSnapshot): boolean =>
	!!snapshot.releaseAt && snapshot.precision !== "tbd";

/**
 * Le premier jour de la période qu'annonce une date imprécise.
 *
 * `release_at` pose chaque période sur son DERNIER jour (`calendarDate` aligne
 * le mois sur la convention des trimestres et des années) : la période court
 * donc de ce début jusqu'à `release_at` inclus.
 */
const periodStart = (releaseAt: Date, precision: DatePrecision | null): Date => {
	const year = releaseAt.getUTCFullYear();
	const month = releaseAt.getUTCMonth();

	switch (precision) {
		case "month":
			return new Date(Date.UTC(year, month, 1));
		case "quarter":
			return new Date(Date.UTC(year, Math.floor(month / 3) * 3, 1));
		case "year":
			return new Date(Date.UTC(year, 0, 1));
		default:
			return releaseAt;
	}
};

const within = (date: Date, of: GameSnapshot): boolean =>
	date >= periodStart(of.releaseAt, of.precision) && date <= of.releaseAt;

/**
 * Un 31 décembre au jour près est presque toujours une année déguisée : une
 * source qui n'a que l'année la pose sur son dernier jour, comme IGDB le fait
 * de ses périodes. Ce qui ne tient qu'à lui reste dans la cloche, sans
 * e-mail (`bellOnly`, lu par `sentByEmail`) : on n'écrit pas aux gens pour
 * une date probablement fausse.
 */
const yearEnd = (date: Date): boolean => date.getUTCMonth() === 11 && date.getUTCDate() === 31;

/**
 * « 31/12/2027 » devenu « 2027 », ou l'inverse (ou « Q4 2027 », « December
 * 2027 ») : la même année déguisée de deux façons, rien n'a bougé.
 */
export const yearEndShuffle = (before: GameSnapshot, after: GameSnapshot): boolean =>
	hasDate(before) &&
	hasDate(after) &&
	before.releaseAt.getTime() === after.releaseAt.getTime() &&
	yearEnd(before.releaseAt) &&
	(before.precision === "day") !== (after.precision === "day");

/**
 * Ce qui a changé entre deux dates, ou `null` si rien ne mérite d'être dit.
 *
 * Silencieux à dessein :
 *  - un jour d'écart au jour près : c'est le fuseau de la source, la même
 *    tolérance que `sameDay` dans `date-resolution.ts` ;
 *  - une ancienne date déjà passée : le jeu est sorti quelque part, et la
 *    sélection bascule sur la sortie suivante (`preferUpcoming`, une autre
 *    région, une autre plateforme). Ce n'est pas un report.
 */
export const classifyDateChange = (
	before: GameSnapshot,
	after: GameSnapshot,
	now: Date
): DateChangeKind | null => {
	const had = hasDate(before);
	const has = hasDate(after);

	if (!had && !has) return null;
	if (!had) return "announced";
	if (!has) return before.releaseAt < now ? null : "tba";

	const old = before.releaseAt;
	const next = after.releaseAt;
	if (old.getTime() === next.getTime() && before.precision === after.precision)
		return null;
	if (old < now) return null;

	if (before.precision === "day" && after.precision === "day") {
		if (Math.abs(utcDay(old) - utcDay(next)) <= 1) return null;
		return next > old ? "delayed" : "moved_up";
	}

	const finer =
		datePrecisionRank(after.precision) < datePrecisionRank(before.precision);
	const coarser =
		datePrecisionRank(after.precision) > datePrecisionRank(before.precision);

	if (finer && within(next, before)) return "confirmed";
	// « 14/05/2027 » devenu « Q2 2027 » : la date s'est dissoute dans une période
	// qui la contient encore. Rien ne dit qu'elle recule.
	if (coarser && within(old, after)) return "changed";

	// Reste deux périodes disjointes : jour, mois, trimestre et année calendaires
	// sont toujours emboîtés ou séparés, jamais à cheval. Leurs fins sont donc
	// dans le même ordre que leurs débuts.
	return next > old ? "delayed" : "moved_up";
};

/** Le jeu suivi, tel que la passe le connaît. */
export interface WatchedFavorite {
	igdbGameId: number;
	createdAt: Date;
	before: GameSnapshot;
}

/**
 * Les notifications qu'appelle un jeu entre deux passes.
 *
 * Les clés de dédoublonnage portent la date concernée : un jeu reporté puis
 * ramené à sa date d'origine doit pouvoir reprévenir de sa sortie imminente,
 * mais une passe relancée la même heure ne doit rien doubler.
 */
export const notificationsFor = (
	favorite: WatchedFavorite,
	after: GameSnapshot,
	now: Date
): NotificationDraft[] => {
	const { before, igdbGameId: id } = favorite;
	const drafts: NotificationDraft[] = [];

	// Un jeu annulé ne sort pas et n'est plus reporté, quoi qu'en disent encore
	// ses lignes de date — que l'annulation ait déjà été signalée ou non.
	if (after.status === "Cancelled") {
		if (before.status === "Cancelled") return [];
		return [
			{
				type: "cancelled",
				data: { from: before.label },
				dedupeKey: `cancelled:${id}`,
			},
		];
	}

	const kind = classifyDateChange(before, after, now);
	const releasedNow =
		!!after.releaseAt &&
		after.precision === "day" &&
		utcDay(after.releaseAt) - utcDay(now) <= 0 &&
		utcDay(after.releaseAt) - utcDay(now) >= -2 &&
		favorite.createdAt < after.releaseAt;

	// Une date qui tombe sur la sortie elle-même — avancée (une sortie surprise),
	// confirmée (« December 2026 » → le 11) ou annoncée le jour J : « Out today »
	// dit déjà tout, et porte l'ancienne date quand elle a été avancée. Deux
	// cartes pour un seul événement, c'est une de trop. Un report ne peut pas en
	// faire partie : une date qui recule ne tombe pas sur aujourd'hui.
	if (kind && !releasedNow) {
		drafts.push({
			type: "date_changed",
			data: {
				kind,
				from: before.label,
				fromPrecision: before.precision,
				to: after.label,
				toPrecision: after.precision,
				releaseAt: after.releaseAt?.toISOString() ?? null,
				...(yearEndShuffle(before, after) ? { bellOnly: true } : {}),
			},
			// L'heure de la passe dans la clé : un aller-retour (A → B → A → B)
			// est deux changements distincts, pas un doublon.
			dedupeKey: `date:${id}:${before.releaseAt?.getTime() ?? "none"}:${
				after.releaseAt?.getTime() ?? "none"
			}:${after.precision}:${now.toISOString().slice(0, 13)}`,
		});
	}

	if (after.releaseAt && after.precision === "day") {
		const daysLeft = utcDay(after.releaseAt) - utcDay(now);
		const day = isoDay(after.releaseAt);
		// « Out in 3 days » le 28 décembre pour une année déguisée : la cloche
		// le dit, l'e-mail s'en abstient.
		const doubtful = yearEnd(after.releaseAt) ? { bellOnly: true } : {};

		// Sorti aujourd'hui, ou depuis peu si une passe a sauté : seulement pour
		// un jeu suivi AVANT sa sortie — suivre un jeu déjà sorti n'appelle pas
		// de « c'est sorti ».
		if (releasedNow) {
			drafts.push({
				type: "released",
				data: {
					date: after.label,
					releaseAt: after.releaseAt.toISOString(),
					...(kind === "moved_up" ? { from: before.label } : {}),
					...doubtful,
				},
				dedupeKey: `released:${id}:${day}`,
			});
		} else if (
			daysLeft > 0 &&
			daysLeft <= RELEASE_SOON_DAYS &&
			// Suivi à l'instant : la carte vient d'afficher la date, la répéter
			// dans la cloche n'apprend rien.
			now.getTime() - favorite.createdAt.getTime() >= DAY_MS
		) {
			drafts.push({
				type: "release_soon",
				data: {
					date: after.label,
					releaseAt: after.releaseAt.toISOString(),
					daysLeft,
					...doubtful,
				},
				dedupeKey: `soon:${id}:${day}`,
			});
		}
	}

	if (
		after.metacritic != null &&
		before.metacritic == null &&
		after.releaseAt &&
		after.releaseAt.getTime() >= now.getTime() - METASCORE_WINDOW_DAYS * DAY_MS &&
		// La critique tombe parfois quelques jours avant la sortie, jamais des
		// mois avant : une note sur un jeu lointain trahit un mauvais rapprochement.
		after.releaseAt.getTime() <= now.getTime() + 14 * DAY_MS
	) {
		drafts.push({
			type: "metascore",
			data: { score: after.metacritic },
			dedupeKey: `metascore:${id}`,
		});
	}

	return drafts;
};

/**
 * Combien de jours la passe se souvient des sorties annoncées : une sortie
 * imminente naît au plus 7 jours avant, « Out today » au plus 2 jours après, et
 * l'écart toléré est d'un jour.
 */
export const ANNOUNCEMENT_MEMORY_DAYS = RELEASE_SOON_DAYS + 3;

/** Une annonce de sortie déjà faite à ce compte, sur ce jeu. */
export interface PastAnnouncement {
	type: string;
	releaseAt: Date | null;
}

/**
 * Une annonce de sortie qui ne dirait rien de neuf.
 *
 * La clé de dédoublonnage porte le jour de sortie : elle arrête la même annonce
 * repassée, pas celle d'une date qui a glissé d'un jour entre deux passes.
 * IGDB et RAWG se disputent souvent la veille et le jour (RAWG date à l'heure
 * américaine, voir `sameDay`) : « Out today » le 11, puis encore le 12 ; « Out
 * in 3 days » pour le 14, puis pour le 15. C'est la même sortie, et un jour
 * d'écart — la tolérance de `classifyDateChange` — suffit à la taire.
 *
 * Après « Out today », une sortie imminente à un jour près n'a pas plus de
 * sens ; l'inverse reste : « Out in 3 days » puis « Out today » sont deux
 * nouvelles. Ce que la personne a retiré de la cloche compte aussi : elle l'a
 * déjà lu.
 */
export const repeatsAnnouncement = (
	draft: NotificationDraft,
	past: PastAnnouncement[]
): boolean => {
	if (draft.type !== "released" && draft.type !== "release_soon") return false;
	if (typeof draft.data.releaseAt !== "string") return false;
	const release = utcDay(new Date(draft.data.releaseAt));

	return past.some(
		(announced) =>
			(announced.type === "released" || announced.type === draft.type) &&
			!!announced.releaseAt &&
			Math.abs(utcDay(announced.releaseAt) - release) <= 1
	);
};

/** Le payload d'un jeu enrichi, réduit à ce que la passe compare. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export const snapshotOf = (game: any): GameSnapshot => ({
	releaseAt: game?.release_at ? new Date(game.release_at) : null,
	precision: game?.date_precision ?? null,
	label: game?.date_label ?? null,
	status: typeof game?.status === "string" ? game.status : null,
	metacritic: typeof game?.metacritic === "number" ? game.metacritic : null,
});

/** La référence a-t-elle bougé ? Sinon, inutile de réécrire le favori. */
export const sameSnapshot = (a: GameSnapshot, b: GameSnapshot): boolean =>
	(a.releaseAt?.getTime() ?? null) === (b.releaseAt?.getTime() ?? null) &&
	a.precision === b.precision &&
	a.label === b.label &&
	a.status === b.status &&
	a.metacritic === b.metacritic;
