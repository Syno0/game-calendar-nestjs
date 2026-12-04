import { isTestMode, OutgoingEmail, redirectForTest, TEST_RECIPIENT } from "./brevo.client";

describe("TEST_EMAIL", () => {
	it("sends to the real recipients when absent, empty or 0", () => {
		expect(isTestMode(undefined)).toBe(false);
		expect(isTestMode("")).toBe(false);
		expect(isTestMode("0")).toBe(false);
		expect(isTestMode(" 0 ")).toBe(false);
	});

	it("redirects on 1, and on any value it does not know", () => {
		// Une faute de frappe pendant l'essai ne doit pas écrire aux utilisateurs.
		expect(isTestMode("1")).toBe(true);
		expect(isTestMode("true")).toBe(true);
		expect(isTestMode("no")).toBe(true);
	});
});

describe("redirectForTest", () => {
	const email: OutgoingEmail = {
		to: { email: "alice@example.com", name: "Alice" },
		subject: "Aion 2 has been delayed to Q2 2027",
		html: "<p>html</p>",
		text: "text",
		headers: { "List-Unsubscribe": "<https://bff.example/email/unsubscribe/t>" },
		tags: ["notifications"],
	};

	it("sends to the test mailbox, naming the real recipient in the subject", () => {
		const redirected = redirectForTest(email);
		expect(redirected.to).toEqual({ email: TEST_RECIPIENT, name: "Alice" });
		expect(redirected.subject).toBe(
			"[TEST → alice@example.com] Aion 2 has been delayed to Q2 2027"
		);
		expect(redirected.tags).toEqual(["notifications", "test"]);
	});

	it("keeps the content and headers being tested, and leaves the original alone", () => {
		const redirected = redirectForTest(email);
		expect(redirected.html).toBe(email.html);
		expect(redirected.text).toBe(email.text);
		expect(redirected.headers).toEqual(email.headers);
		expect(email.to.email).toBe("alice@example.com");
		expect(email.tags).toEqual(["notifications"]);
	});

	it("leaves alone an email already addressed to the test mailbox", () => {
		// L'essai de /admin : un second préfixe ne nommerait que la boîte de test.
		const adminTest = { ...email, to: { email: TEST_RECIPIENT }, subject: "[TEST · Alice] Hi" };
		expect(redirectForTest(adminTest)).toBe(adminTest);
	});
});
