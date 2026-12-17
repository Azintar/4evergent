import { test } from "node:test";
import assert from "node:assert/strict";
import { extractAssetIdentity } from "../src/asset-identity.js";
import { normalizePolicyRules } from "../src/validation.js";
import type { AgentIntent } from "@4evergent/shared";

// A bare non-native asset code on a payment intent carries no issuer, so it
// can only be resolved when the policy names exactly one issuer for that
// code across maxTxAmount and dailySpendingLimit. Anything else is
// ambiguous and must resolve to null rather than guessing an issuer.

const USDC_ISSUER = "GDI73WJ4SX7LOG3XZDJC3KCK6ED6E5NBYK2JUBQSPBCNNWEG3ZN7T75U";
const OTHER_ISSUER = "GAAZI4TCR3TY5OJHCTJC2A4QSY6CJWJH5IAJTGKIN2ER7LBNVKOCCWN7";
const USDC = `USDC:${USDC_ISSUER}`;

function bareUsdcPayment(): AgentIntent {
  return {
    type: "payment",
    asset: "USDC",
    destination: "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF",
    amount: "10",
    reason: "bare-code resolution test",
  } as AgentIntent;
}

test("bare asset code resolves to the single issuer named in maxTxAmount", () => {
  const rules = normalizePolicyRules({
    maxTxAmount: { [USDC]: "100" },
    dailySpendingLimit: {},
  });
  assert.equal(extractAssetIdentity(bareUsdcPayment(), rules), USDC);
});

test("bare asset code resolves to the single issuer named in dailySpendingLimit", () => {
  const rules = normalizePolicyRules({
    maxTxAmount: {},
    dailySpendingLimit: { [USDC]: "500" },
  });
  assert.equal(extractAssetIdentity(bareUsdcPayment(), rules), USDC);
});

test("bare asset code resolves when both limit maps name the same issuer", () => {
  const rules = normalizePolicyRules({
    maxTxAmount: { [USDC]: "100" },
    dailySpendingLimit: { [USDC]: "500" },
  });
  assert.equal(extractAssetIdentity(bareUsdcPayment(), rules), USDC);
});

test("bare asset code is ambiguous when the policy names two issuers", () => {
  const rules = normalizePolicyRules({
    maxTxAmount: { [USDC]: "100" },
    dailySpendingLimit: { [`USDC:${OTHER_ISSUER}`]: "500" },
  });
  assert.equal(extractAssetIdentity(bareUsdcPayment(), rules), null);
});

test("bare asset code does not resolve when the policy names no issuer for it", () => {
  const rules = normalizePolicyRules({
    maxTxAmount: { XLM: "100" },
    dailySpendingLimit: { XLM: "500" },
  });
  assert.equal(extractAssetIdentity(bareUsdcPayment(), rules), null);
  assert.equal(extractAssetIdentity(bareUsdcPayment()), null);
});
