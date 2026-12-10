/** User-metadata line in the DeepSeek chat application's reminder format. */

/** Languages with a weekday and language-name entry, by ISO 639 language code. */
export const REMINDER_LANGUAGES = ['zh', 'en', 'ja', 'es', 'fr', 'de', 'ru', 'pt'] as const

/** One language the reminder can be written in. */
export type ReminderLanguage = typeof REMINDER_LANGUAGES[number]

/** Weekday names as `Intl.DateTimeFormat('en-US', { weekday: 'long' })` reports them. */
type Weekday = 'Monday' | 'Tuesday' | 'Wednesday' | 'Thursday' | 'Friday' | 'Saturday' | 'Sunday'

/** One language's own name and its weekday names, as the chat application writes them. */
interface Vocabulary {
  readonly name: string
  readonly weekdays: Readonly<Record<Weekday, string>>
}

/** Build one weekday table from names listed Monday first. */
function week(
  monday: string, tuesday: string, wednesday: string, thursday: string, friday: string, saturday: string, sunday: string,
): Vocabulary['weekdays'] {
  return { Monday: monday, Tuesday: tuesday, Wednesday: wednesday, Thursday: thursday, Friday: friday, Saturday: saturday, Sunday: sunday }
}

const VOCABULARY: Readonly<Record<ReminderLanguage, Vocabulary>> = {
  zh: { name: '中文', weekdays: week('星期一', '星期二', '星期三', '星期四', '星期五', '星期六', '星期日') },
  en: { name: 'English', weekdays: week('Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday') },
  ja: { name: '日本語', weekdays: week('月曜日', '火曜日', '水曜日', '木曜日', '金曜日', '土曜日', '日曜日') },
  es: { name: 'español', weekdays: week('Lunes', 'Martes', 'Miércoles', 'Jueves', 'Viernes', 'Sábado', 'Domingo') },
  fr: { name: 'français', weekdays: week('Lundi', 'Mardi', 'Mercredi', 'Jeudi', 'Vendredi', 'Samedi', 'Dimanche') },
  de: { name: 'Deutsch', weekdays: week('Montag', 'Dienstag', 'Mittwoch', 'Donnerstag', 'Freitag', 'Samstag', 'Sonntag') },
  ru: { name: 'русский', weekdays: week('Понедельник', 'Вторник', 'Среда', 'Четверг', 'Пятница', 'Суббота', 'Воскресенье') },
  pt: {
    name: 'português',
    weekdays: week('Segunda-feira', 'Terça-feira', 'Quarta-feira', 'Quinta-feira', 'Sexta-feira', 'Sábado', 'Domingo'),
  },
}

/** Platform segment. The chat application writes `App` for its mobile clients and `Web` for every other client. */
const PLATFORM = 'Web'

/**
 * Select the reminder language for a BCP 47 locale.
 * @param locale - a valid locale tag, such as the Host process locale.
 * @returns the entry for the tag's language subtag, or English when it has none.
 */
export function reminderLanguage(locale: string): ReminderLanguage {
  const language = new Intl.Locale(locale).language
  return REMINDER_LANGUAGES.find(candidate => candidate === language) ?? 'en'
}

/**
 * Render `<date>,<weekday>,<location>,<platform>,<language>` for one instant.
 * The location segment is empty: the Host has no location for the person.
 * @param now - epoch milliseconds to describe.
 * @param timeZone - IANA zone whose calendar date is reported.
 * @param language - language of the weekday and language segments.
 * @returns the reminder line.
 * @throws RangeError when `timeZone` is not a zone the platform accepts.
 */
export function renderReminder(now: number, timeZone: string, language: ReminderLanguage): string {
  const formatter = new Intl.DateTimeFormat('en-US', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit', weekday: 'long' })
  const parts = Object.fromEntries(
    formatter.formatToParts(now).map(part => [part.type, part.value]),
  ) as Record<'year' | 'month' | 'day', string> & { weekday: Weekday }
  const vocabulary = VOCABULARY[language]
  return `${parts.year}-${parts.month}-${parts.day},${vocabulary.weekdays[parts.weekday]},,${PLATFORM},${vocabulary.name}`
}
