import type { CustomerChange, CustomerNames } from '@docs-hub/shared'
import { useState } from 'react'

/** The owner's answer to what another customer means. It counts only for the two names it was given for. */
export function useCustomerAnswer(names: CustomerNames | null) {
  const [given, setGiven] = useState<{ names: string; answer: CustomerChange } | null>(null)
  const key = names && JSON.stringify([names.from, names.to])
  return {
    answer: key !== null && given?.names === key ? given.answer : null,
    setAnswer: (answer: CustomerChange) => setGiven(key === null ? null : { names: key, answer }),
    /** Forgets the answer: the next question about the same names starts with nothing chosen. */
    forget: () => setGiven(null),
  }
}
