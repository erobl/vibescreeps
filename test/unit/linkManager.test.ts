import "../../src/main";
import { assert } from "chai";
import { LinkManager } from "../../src/managers/LinkManager";

function makePos(x: number, y: number) {
  return {
    inRangeTo(other: { x: number; y: number }, range: number) {
      return Math.max(Math.abs(x - other.x), Math.abs(y - other.y)) <= range;
    },
    x,
    y
  };
}

describe("LinkManager.classifyLinks", () => {
  it("classifies controller, storage, and source links accurately", () => {
    const controller = { pos: makePos(13, 10) } as any;
    const storage = { pos: makePos(28, 14) } as any;
    const sources = [{ pos: makePos(20, 5) }, { pos: makePos(30, 27) }] as any[];

    const ctrlLink = { id: "ctrl", pos: makePos(15, 10) } as any;
    const storLink = { id: "stor", pos: makePos(28, 15) } as any;
    const srcLink1 = { id: "src1", pos: makePos(21, 5) } as any;
    const srcLink2 = { id: "src2", pos: makePos(30, 25) } as any;

    const result = LinkManager.classifyLinks([ctrlLink, storLink, srcLink1, srcLink2], controller, storage, sources);
    assert.equal(result.controllerLink, ctrlLink);
    assert.equal(result.storageLink, storLink);
    assert.deepEqual(result.sourceLinks, [srcLink1, srcLink2]);
  });
});
