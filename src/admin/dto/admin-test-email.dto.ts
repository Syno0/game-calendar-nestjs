import { ApiProperty } from "@nestjs/swagger";
import { IsString, Matches } from "class-validator";

export class AdminTestEmailDto {
	/** Le compte dont les likes remplissent l'e-mail ; il ne le reçoit pas. */
	@ApiProperty({ example: "cmtolt4bg0000rz0iq5f0iplz" })
	@IsString()
	@Matches(/^[a-z0-9]{1,40}$/)
	userId: string;
}
