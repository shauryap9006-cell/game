import GUI from 'lil-gui';
import { GameSettings, HERO_OPTIONS, HeroId, QualityPreset } from '../core/types';

/**
 * Builds the hidden-by-default backtick (`) debug atelier panel for live rendering tuning.
 */
export function createAtelierDebugGui(
  settings: GameSettings,
  onUpdateSettings: (partial: Partial<GameSettings>) => void
): GUI {
  const gui = new GUI({ title: 'Painterly Atelier (`)' });
  gui.hide();

  gui
    .add(
      settings,
      'hero',
      Object.fromEntries(HERO_OPTIONS.map((h) => [`${h.label} (${h.subtitle})`, h.id]))
    )
    .name('Hero Character')
    .listen()
    .onChange((v: HeroId) => onUpdateSettings({ hero: v }));

  gui
    .add(settings, 'quality', ['low', 'medium', 'high', 'ultra'])
    .name('Quality Preset')
    .onChange((v: QualityPreset) => onUpdateSettings({ quality: v }));

  gui
    .add(settings, 'painterlyIntensity', 0, 1, 0.02)
    .name('Painterly Brush')
    .onChange((v: number) => onUpdateSettings({ painterlyIntensity: v }));

  gui
    .add(settings, 'timeOfDay', 0, 24, 0.05)
    .name('Time of Day')
    .listen()
    .onChange((v: number) => onUpdateSettings({ timeOfDay: v }));

  gui
    .add(settings, 'windStrength', 0.2, 2.0, 0.05)
    .name('Wind Strength')
    .onChange((v: number) => onUpdateSettings({ windStrength: v }));

  const toggles: Array<{ key: 'autoDayCycle' | 'leafPhysics' | 'shadows'; label: string }> = [
    { key: 'autoDayCycle', label: 'Auto Day Cycle' },
    { key: 'leafPhysics', label: 'Leaf Physics' },
    { key: 'shadows', label: 'Soft Shadows' },
  ];

  for (const t of toggles) {
    gui
      .add(settings, t.key)
      .name(t.label)
      .onChange((v: boolean) => onUpdateSettings({ [t.key]: v } as Partial<GameSettings>));
  }

  return gui;
}
