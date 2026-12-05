import { test } from "node:test";
import assert from "node:assert/strict";
import { isInvalidGrant, signInEndedMessage, SignInEndedError } from "../src/google/authErrors";

const DAY = 86_400_000;

test("isInvalidGrant only matches Google's 400 invalid_grant answer", () => {
	assert.equal(isInvalidGrant(400, { error: "invalid_grant", error_description: "Token has been expired or revoked." }), true);
	assert.equal(isInvalidGrant(400, { error: "invalid_client" }), false, "a wrong client secret is a different problem");
	assert.equal(isInvalidGrant(500, { error: "invalid_grant" }), false, "a server error isn't an ended sign-in");
	assert.equal(isInvalidGrant(400, null), false);
	assert.equal(isInvalidGrant(400, "invalid_grant"), false);
});

test("signInEndedMessage points at Testing mode only when the timing fits", () => {
	const now = 100 * DAY;
	assert.match(signInEndedMessage(now - 7 * DAY, now), /7 days after you signed in/);
	assert.match(signInEndedMessage(now - 7 * DAY, now), /Testing mode/);
	assert.match(signInEndedMessage(now - 20 * DAY, now), /20 days after/, "still plausible if Obsidian was closed for a while");
	assert.match(signInEndedMessage(now - 2 * DAY, now), /too soon for Testing mode/);
	assert.match(signInEndedMessage(now - 2 * DAY, now), /revoked/);
	assert.match(signInEndedMessage(now - 3_600_000, now), /less than a day/);
	assert.match(signInEndedMessage(undefined, now), /Testing mode/, "without a sign-in date, list the common causes");
	for (const m of [signInEndedMessage(undefined, now), signInEndedMessage(now - 7 * DAY, now)]) {
		assert.match(m, /^Google ended your sign-in\. Sign in again/);
	}
});

test("SignInEndedError is recognisable by type", () => {
	const e = new SignInEndedError("x");
	assert.ok(e instanceof Error && e instanceof SignInEndedError);
	assert.equal(e.name, "SignInEndedError");
});
