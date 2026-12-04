import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { Type } from "class-transformer";
import {
	ArrayMaxSize,
	IsArray,
	IsBoolean,
	IsInt,
	IsOptional,
	Min,
	ValidateNested,
} from "class-validator";

export class GameEmailSettingDto {
	@ApiProperty({ description: "IGDB game id", example: 121395 })
	@IsInt()
	@Min(1)
	igdbGameId: number;

	@ApiProperty({ description: "Send email alerts for this game" })
	@IsBoolean()
	enabled: boolean;
}

export class UpdateEmailSettingsDto {
	@ApiPropertyOptional({ description: "Send email alerts at all" })
	@IsOptional()
	@IsBoolean()
	enabled?: boolean;

	@ApiPropertyOptional({ type: [GameEmailSettingDto], description: "Per-game switches" })
	@IsOptional()
	@IsArray()
	@ArrayMaxSize(1000)
	@ValidateNested({ each: true })
	@Type(() => GameEmailSettingDto)
	games?: GameEmailSettingDto[];
}

export class UnsubscribeDto {
	@ApiPropertyOptional({
		description: "true re-subscribes (the undo button); false or omitted unsubscribes",
	})
	@IsOptional()
	@IsBoolean()
	subscribe?: boolean;
}

export class TestEmailDto {
	@ApiPropertyOptional({ description: "Actually send it through Brevo, not just render it" })
	@IsOptional()
	@IsBoolean()
	send?: boolean;
}
