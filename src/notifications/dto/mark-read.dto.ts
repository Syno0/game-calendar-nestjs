import { ApiPropertyOptional } from "@nestjs/swagger";
import { ArrayMaxSize, IsArray, IsOptional, IsString } from "class-validator";

export class MarkReadDto {
	@ApiPropertyOptional({
		description: "Notifications to mark as read; all of them when omitted",
		type: [String],
	})
	@IsOptional()
	@IsArray()
	@ArrayMaxSize(200)
	@IsString({ each: true })
	ids?: string[];
}
