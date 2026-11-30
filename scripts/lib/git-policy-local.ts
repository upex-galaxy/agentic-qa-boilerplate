export interface LocalStrategy {
  slug: string
  copy: Record<'en' | 'es', [label: string, day: string]>
  ephemeral_pattern: string | null
}

export const LOCAL_STRATEGIES: LocalStrategy[] = [
  {
    slug: 'sdet',
    copy: {
      en: ['SDET suite trunk', 'Test work goes to a per-suite trunk (test/<module>-suite) and reaches main in one final pull request.'],
      es: ['Trunk de suite SDET', 'El trabajo de tests va a un trunk por suite (test/<module>-suite) y llega a main en un único pull request final.'],
    },
    ephemeral_pattern: 'test/<module>-suite',
  },
];
