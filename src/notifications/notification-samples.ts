import { DatePrecision, releaseLabels } from "../app.service";
import { DateRow } from "../rawg/date-resolution";

/**
 * Un échantillon de chaque notification, pour éprouver la cloche sans attendre
 * qu'un éditeur reporte un jeu. Outil du poste de développement : la route qui
 * s'en sert n'existe que sous `DEV_TOOLS=true` (voir le contrôleur).
 *
 * Les jeux sont les vrais favoris du compte — un clic ouvre donc une vraie
 * fiche —, mais les dates sont inventées : la fiche ne les confirmera pas.
 */

export interface SampleGame {
	igdbGameId: number;
	gameName: string;
	coverUrl: string | null;
}

export interface SampleNotification extends SampleGame {
	type: string;
	data: Record<string, unknown>;
	dedupeKey: string;
	createdAt: Date;
	readAt: Date | null;
}

const HOUR_MS = 3600 * 1000;

/** Les identifiants de `/date_formats` qu'attend `releaseLabels`. */
const FORMAT: Record<Exclude<DatePrecision, "quarter" | "tbd">, number> = {
	day: 0,
	month: 1,
	year: 2,
};

interface Moment {
	label: string;
	precision: DatePrecision;
	releaseAt: string;
}

/**
 * Une date telle que le payload d'un jeu la porterait. Les libellés passent par
 * `releaseLabels`, celui du calendrier : un échantillon au format différent
 * mettrait à l'épreuve autre chose que ce que la cloche affichera vraiment.
 * `releaseAt` est la FIN de la période, comme `release_at`.
 */
const moment = (now: Date, offsetDays: number, precision: "day" | "month" | "quarter"): Moment => {
	const day = new Date(
		Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + offsetDays)
	);
	const year = day.getUTCFullYear();
	const quarter = Math.floor(day.getUTCMonth() / 3) + 1;

	let end = day;
	let format = FORMAT.day;
	if (precision === "month") {
		end = new Date(Date.UTC(year, day.getUTCMonth() + 1, 0));
		format = FORMAT.month;
	} else if (precision === "quarter") {
		end = new Date(Date.UTC(year, quarter * 3, 0));
		format = FORMAT.year + quarter;
	}

	const row = { date: day.getTime() / 1000, date_format: { id: format } } as unknown as DateRow;
	return { label: releaseLabels(row).label, precision, releaseAt: end.toISOString() };
};

const change = (kind: string, from: Moment | null, to: Moment | null) => ({
	kind,
	from: from?.label ?? null,
	fromPrecision: from?.precision ?? null,
	to: to?.label ?? (kind === "tba" ? "TBD" : null),
	toPrecision: to?.precision ?? (kind === "tba" ? "tbd" : null),
	releaseAt: to?.releaseAt ?? null,
});

export const sampleNotifications = (games: SampleGame[], now: Date): SampleNotification[] => {
	const today = moment(now, 0, "day");
	const soon = moment(now, 3, "day");
	const confirmedDay = moment(now, 75, "day");
	const changedDay = moment(now, 60, "day");

	// Du plus récent au plus ancien, comme la cloche les range. `ago` en heures ;
	// les trois derniers sont déjà lus, pour voir les deux apparences côte à côte.
	const drafts: { type: string; data: Record<string, unknown>; ago: number; read?: boolean }[] = [
		{
			type: "date_changed",
			data: change("delayed", moment(now, 24, "day"), moment(now, 150, "quarter")),
			ago: 0.03,
		},
		{
			type: "release_soon",
			data: { date: soon.label, releaseAt: soon.releaseAt, daysLeft: 3 },
			ago: 0.4,
		},
		{ type: "released", data: { date: today.label, releaseAt: today.releaseAt }, ago: 1 },
		{
			type: "date_changed",
			data: change("moved_up", moment(now, 120, "month"), moment(now, 45, "day")),
			ago: 3,
		},
		{
			type: "date_changed",
			data: change("confirmed", moment(now, 75, "quarter"), confirmedDay),
			ago: 5,
		},
		{ type: "date_changed", data: change("announced", null, moment(now, 240, "month")), ago: 24 },
		{ type: "metascore", data: { score: 87 }, ago: 26 },
		{
			type: "date_changed",
			data: change("changed", changedDay, moment(now, 60, "quarter")),
			ago: 48,
			read: true,
		},
		{
			type: "date_changed",
			data: change("tba", moment(now, 90, "month"), null),
			ago: 72,
			read: true,
		},
		{
			type: "cancelled",
			data: { from: moment(now, 30, "day").label },
			ago: 120,
			read: true,
		},
	];

	// Un lot par clic : la clé doit rester unique par compte, et un second clic
	// doit ajouter un second lot plutôt que se heurter au premier.
	const batch = now.getTime().toString(36);

	return drafts.map((draft, index) => {
		const game = games[index % games.length];
		const createdAt = new Date(now.getTime() - draft.ago * HOUR_MS);
		return {
			igdbGameId: game.igdbGameId,
			gameName: game.gameName,
			coverUrl: game.coverUrl,
			type: draft.type,
			data: draft.data,
			dedupeKey: `dev:${batch}:${index}`,
			createdAt,
			readAt: draft.read ? new Date(createdAt.getTime() + HOUR_MS) : null,
		};
	});
};
