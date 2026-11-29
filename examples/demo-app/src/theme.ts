export const colors = {
  background: '#F7F7FA',
  surface: '#FFFFFF',
  text: '#1B1B1F',
  muted: '#6B6B76',
  primary: '#3B5BDB',
  primaryText: '#FFFFFF',
  border: '#D9D9E0',
  error: '#C92A2A',
  success: '#2B8A3E',
  premium: '#F08C00',
} as const;

export const spacing = {
  xs: 4,
  sm: 8,
  md: 16,
  lg: 24,
  xl: 32,
} as const;

// Layout breakpoints in density-independent pixels (CSS px on web).
export const breakpoints = {
  // Small phones (iPhone SE / mini class): plan cards switch to a two-line layout.
  compact: 400,
  // Tablets and desktop browsers.
  wide: 768,
} as const;
