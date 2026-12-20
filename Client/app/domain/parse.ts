import { capitalize } from './text'

/** Text of a record as the user typed it: «?», punctuation and case kept, only the first letter capitalised */
export function cleanRecordText(text: string): string {
  return capitalize(text.replace(/[\s,;:]+$/, '').trim())
}
