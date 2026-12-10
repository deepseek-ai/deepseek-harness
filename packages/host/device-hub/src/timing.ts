/** Bounds shared by the Host configuration and the retry interval read from a Remote failure. */
export const pollInterval = { min: 100, max: 2_147_483_647, default: 2000 } as const
