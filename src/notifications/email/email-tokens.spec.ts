import { readUnsubscribeToken, unsubscribeToken } from "./email-tokens";

describe("email unsubscribe tokens", () => {
	const secret = "a-long-test-secret";
	const userId = "clx0abc123def456ghi789jkl";

	it("round-trips the global and the per-game scope", () => {
		expect(readUnsubscribeToken(unsubscribeToken(userId, "all", secret), secret)).toEqual({
			userId,
			scope: "all",
		});
		expect(readUnsubscribeToken(unsubscribeToken(userId, 121395, secret), secret)).toEqual({
			userId,
			scope: 121395,
		});
	});

	it("only fits URL-safe characters", () => {
		expect(unsubscribeToken(userId, "all", secret)).toMatch(/^[A-Za-z0-9._-]+$/);
	});

	it("refuses a token signed with another key", () => {
		const token = unsubscribeToken(userId, "all", "another-secret");
		expect(readUnsubscribeToken(token, secret)).toBeNull();
	});

	it("refuses a token whose user or scope was swapped", () => {
		const signature = unsubscribeToken(userId, 42, secret).split(".")[2];
		// La signature d'un jeu ne vaut pas pour « tout », ni pour un autre compte.
		expect(readUnsubscribeToken(`${userId}.all.${signature}`, secret)).toBeNull();
		expect(readUnsubscribeToken(`${userId}.43.${signature}`, secret)).toBeNull();
		expect(readUnsubscribeToken(`clx0other.42.${signature}`, secret)).toBeNull();
	});

	it("refuses malformed input and an empty key", () => {
		const token = unsubscribeToken(userId, "all", secret);
		expect(readUnsubscribeToken("", secret)).toBeNull();
		expect(readUnsubscribeToken(`${token}x`, secret)).toBeNull();
		expect(readUnsubscribeToken(token.replace(".all.", ".0."), secret)).toBeNull();
		expect(readUnsubscribeToken(`../${token}`, secret)).toBeNull();
		expect(readUnsubscribeToken(unsubscribeToken(userId, "all", ""), "")).toBeNull();
	});
});
