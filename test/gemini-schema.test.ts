import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { toGeminiSchema } from "../src/adapters/gemini-schema.js";

describe("toGeminiSchema", () => {
  it("rewrites const into a single-value enum", () => {
    const schema = toGeminiSchema({
      type: "object",
      properties: {
        mode: { anyOf: [{ const: "read" }, { const: "write" }] },
      },
    });

    assert.deepEqual(schema, {
      type: "object",
      properties: {
        mode: { anyOf: [{ type: "string", enum: ["read"] }, { type: "string", enum: ["write"] }] },
      },
    });
  });

  it("drops keywords the Gemini Schema proto rejects", () => {
    const schema = toGeminiSchema({
      $schema: "http://json-schema.org/draft-07/schema#",
      type: "object",
      additionalProperties: false,
      properties: {
        env: { type: "object", patternProperties: { ".*": { type: "string" } } },
        note: { type: "string", maxLength: 10, deprecated: true },
      },
    });

    assert.equal("$schema" in schema, false);
    assert.equal("additionalProperties" in schema, false);
    assert.deepEqual(schema, {
      type: "object",
      properties: {
        env: { type: "object" },
        note: { type: "string", maxLength: 10 },
      },
    });
  });

  it("maps nullable type arrays and keeps enums valid for draft 2020-12", () => {
    const schema = toGeminiSchema({ type: ["string", "null"], enum: ["a", null] });

    assert.equal(schema.type, "string");
    assert.equal(schema.nullable, true);
    /* Mixed-type enums are dropped rather than stringified. */
    assert.equal(schema.enum, undefined);
    assert.deepEqual(toGeminiSchema({ const: 5 }), { type: "number" });
  });

  it("flattens allOf and converts oneOf to anyOf", () => {
    const schema = toGeminiSchema({
      allOf: [{ type: "object", properties: { a: { type: "string" } } }, { properties: { b: { type: "integer" } } }],
    });
    assert.deepEqual(schema, {
      type: "object",
      properties: { a: { type: "string" }, b: { type: "integer" } },
    });

    const oneOf = toGeminiSchema({ oneOf: [{ const: 1 }, { const: 2 }] });
    assert.deepEqual(oneOf, { anyOf: [{ type: "number" }, { type: "number" }] });
  });

  it("keeps required only for declared properties and handles empty schemas", () => {
    assert.deepEqual(toGeminiSchema({ type: "object", required: ["a", 3] }), { type: "object" });
    assert.deepEqual(
      toGeminiSchema({ type: "object", properties: { a: { type: "string" } }, required: ["a", "b"] }),
      { type: "object", properties: { a: { type: "string" } }, required: ["a"] }
    );
    assert.deepEqual(toGeminiSchema(undefined), {});
    assert.deepEqual(toGeminiSchema(null), {});
  });
});
