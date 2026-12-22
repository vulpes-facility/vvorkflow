const english = new Intl.PluralRules('en-US')

/** The noun for a count, by the English plural rule: one member, 2 members. */
export function plural(count: number, one: string, other = `${one}s`) {
  return english.select(count) === 'one' ? one : other
}

/** A count and its noun, such as "1 member" or "3 members". */
export function counted(count: number, one: string, other?: string) {
  return `${count} ${plural(count, one, other)}`
}
