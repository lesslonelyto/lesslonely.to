import assert from "node:assert/strict"
import test from "node:test"
import { eventCoverProps } from "./event-cover.ts"

const dimensions = { width: 112, height: 112 }
const luma = "https://images.lumacdn.com"

test("Luma covers get two sizes without multiplying the device pixel ratio twice", () => {
  const cover = eventCoverProps(
    `${luma}/cdn-cgi/image/fit=cover,dpr=2,width=200,height=200/uploads/cover.png?v=1`,
    dimensions
  )
  const oneX = `${luma}/cdn-cgi/image/fit=cover,dpr=1,width=112,height=112/uploads/cover.png?v=1`
  const twoX = `${luma}/cdn-cgi/image/fit=cover,dpr=1,width=224,height=224/uploads/cover.png?v=1`
  assert.equal(cover?.src, oneX)
  assert.equal(cover?.srcSet, `${oneX} 1x, ${twoX} 2x`)
})

test("raw Luma covers get resized and unrecognized URLs load directly", () => {
  assert.equal(
    eventCoverProps(`${luma}/gallery-images/cover.jpg`, dimensions)?.src,
    `${luma}/cdn-cgi/image/format=auto,fit=cover,quality=75,dpr=1,width=112,height=112/gallery-images/cover.jpg`
  )
  for (const src of [
    `${luma}/unrecognized.jpg`,
    "https://example.com/cover.jpg",
  ]) {
    const cover = eventCoverProps(src, dimensions)
    assert.equal(cover?.src, src)
    assert.equal(cover?.srcSet, undefined)
  }
  assert.equal(eventCoverProps("not a URL", dimensions), undefined)
})
