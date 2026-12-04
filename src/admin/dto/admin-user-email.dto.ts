import { ApiProperty } from "@nestjs/swagger";
import { IsBoolean } from "class-validator";

export class SetUserEmailNotificationsDto {
	@ApiProperty({ example: false })
	@IsBoolean()
	enabled: boolean;
}
