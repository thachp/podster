import { describe, expect, it } from "vitest";
import { forwardRecord, isVersioned, newerRecord } from "./answered-record";

const at = (version: number, id = "r_1") => ({ id, version });

describe("our own answer for a record", () => {
  it("is shown only while it's newer than the page's read of the same record", () => {
    expect(newerRecord(at(2), at(3))).toEqual(at(3));
    expect(newerRecord(at(3), at(3))).toEqual(at(3));
    expect(newerRecord(at(5), at(3))).toEqual(at(5));
    expect(newerRecord(at(2), at(9, "r_2"))).toEqual(at(2));
    expect(newerRecord(at(2), null)).toEqual(at(2));
  });

  it("only ever moves forward for one record", () => {
    expect(forwardRecord(at(4), at(3))).toEqual(at(4));
    expect(forwardRecord(at(3), at(4))).toEqual(at(4));
    expect(forwardRecord(at(3), null)).toEqual(at(3));
    expect(forwardRecord(at(8), at(1, "r_2"))).toEqual(at(1, "r_2"));
  });

  it("takes only an object with a string id and a numeric version", () => {
    expect(isVersioned(at(1))).toBe(true);
    expect(isVersioned({ id: "r_1", version: "1" })).toBe(false);
    expect(isVersioned(null)).toBe(false);
    expect(isVersioned({ moved: 2 })).toBe(false);
  });
});
