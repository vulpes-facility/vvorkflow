export const deep = async () => (await import('./deep.js')).value
const works = (run) => {
  try {
    return run() === true
  } catch (error) {
    return `${error?.name}: ${error?.message}`
  }
}
/** The parts of the language that the libraries use when they run. */
export const features = () => ({
  vFlag: works(() => new RegExp('^[\\p{L}--[a-z]]$', 'v').test('A')),
  lookbehind: works(() => new RegExp('(?<!a)b').test('cb')),
  hasOwn: works(() => Object.hasOwn({ a: 1 }, 'a')),
  at: works(() => [1, 2].at(-1) === 2),
  segmenter: works(
    () => [...new Intl.Segmenter().segment('각e\u0301')].length === 2,
  ),
  structuredClone: works(() => structuredClone({ a: 1 }).a === 1),
  withResolvers: works(() => typeof Promise.withResolvers === 'function'),
  toSorted: works(() => [2, 1].toSorted()[0] === 1),
  setMethods: works(() => new Set([1]).union(new Set([2])).size === 2),
  iteratorHelpers: works(
    () =>
      [1]
        .values()
        .map((x) => x + 1)
        .next().value === 2,
  ),
})
