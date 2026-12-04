import { Injectable, NotFoundException } from "@nestjs/common";
import { PrismaService } from "../prisma/prisma.service";

@Injectable()
export class AdminUsersService {
	constructor(private readonly prisma: PrismaService) {}

	/**
	 * L'interrupteur général des alertes par e-mail d'un compte, le même que
	 * celui de la page des likes et du lien de désinscription.
	 *
	 * Les réglages par jeu ne bougent pas : la personne les retrouve tels
	 * quels si les alertes sont rallumées. Ce qui attend déjà son envoi suit le
	 * nouveau réglage, puisque `NotificationMailer` le relit au moment de
	 * l'envoi.
	 */
	async setEmailNotifications(
		userId: string,
		enabled: boolean
	): Promise<{ id: string; emailNotifications: boolean }> {
		// `updateMany` : un identifiant inconnu donne 0 ligne, pas une
		// exception Prisma à traduire.
		const { count } = await this.prisma.user.updateMany({
			where: { id: userId },
			data: { emailNotifications: enabled },
		});
		if (count === 0) throw new NotFoundException("Unknown user");
		return { id: userId, emailNotifications: enabled };
	}
}
