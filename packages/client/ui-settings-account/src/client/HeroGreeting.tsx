/** Account layer of the blank-home headline: greets a signed-in account by the time of day in some appearances of its blank home. */
import { useState } from 'react'
import type { HocShare, HostObservable, InjectFace, PropsLocale, SlotMap } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { AccountSnapshot } from './AccountSection.tsx'
import type { AccountKey } from './locales.ts'
import css from './HeroGreeting.module.css'

/** Injected share of the account greeting layer. */
export interface HeroGreetingInjected {
  hooks: {
    account: HostObservable<AccountSnapshot>
  }
}

/** The account state, the account copy, and the default headline the layer wraps. */
type HeroGreetingProps = PropsLocale<'settings.account'> & InjectFace<HeroGreetingInjected>
  & HocShare<SlotMap['conversation.hero.headline']>

/** Lines from 11:00 to 17:59; the minute a home appears in picks one, so each takes a third of daytime greetings. */
const DAYTIME_GREETINGS: readonly AccountKey[] = ['greetingCreateToday', 'greetingDeepDive', 'greetingWelcomeBack']

/**
 * Choose the greeting of a blank home. A home greets when the second it appeared in ends in 0, 1, or 2, so three of
 * ten appearances greet and a fixed clock reproduces the outcome.
 * @param at - device-local time the blank home appeared.
 * @returns the line of that hour, picked by the minute from 11:00 to 17:59, or undefined when the home keeps the
 * default headline.
 */
function greetingAt(at: Date): AccountKey | undefined {
  if (at.getSeconds() % 10 >= 3) return undefined
  const hour = at.getHours()
  if (hour < 5) return 'greetingLateNight'
  if (hour < 11) return 'greetingMorning'
  if (hour < 18) return DAYTIME_GREETINGS[at.getMinutes() % DAYTIME_GREETINGS.length]
  return 'greetingEvening'
}

/**
 * Greet a signed-in account in place of the default headline text. The device clock decides once, when
 * this home appears, whether it greets and with which line; the greeting shows only while the account is signed in.
 * @param props - the account state, the account copy, and the default headline.
 * @returns the greeting, or the default headline unchanged.
 */
export function HeroGreeting({ children, t, useAccount }: HeroGreetingProps) {
  const [greeting] = useState(() => greetingAt(new Date()))
  const signedIn = useAccount(snapshot => snapshot.view?.status === 'credential-stored')
  if (greeting === undefined || !signedIn) return children
  return <span className={css.greeting}>{t(greeting)}</span>
}
