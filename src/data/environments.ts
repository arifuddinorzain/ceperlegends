import { ArenaDefinition, ArenaId } from '../types/game';

export const ARENAS: ArenaDefinition[] = [
  {
    id: 'kampung',
    name: 'Halaman Rumah Kampung',
    subtitle: 'Pasir halus, batu kecil & redup pokok kelapa',
    description:
      'Gelanggang tanah berpasir di halaman rumah kayu tradisional. Geseran tinggi membantu kawalan menimpang yang tepat.',
    arenaRadius: 5.8,
    surface: {
      friction: 0.78,
      restitution: 0.15,
      linearDamping: 0.88,
      angularDamping: 1.05,
      acoustic: 'sand',
      rollingResistance: 0.92,
    },
    skyTopColor: '#31254d',
    skyBottomColor: '#fb923c',
    fogColor: '#4c3242',
    sunColor: '#ffb36b',
    sunIntensity: 2.65,
    sunPosition: [14, 7.5, -16],
    ambientColor: '#7c4a3a',
    ambientIntensity: 0.95,
    previewGradient: 'linear-gradient(135deg, #3b2654 0%, #c2410c 58%, #f59e0b 100%)',
  },
  {
    id: 'sekolah',
    name: 'Kawasan Sekolah',
    subtitle: 'Dataran konkrit berkapur & garisan padang',
    description:
      'Kawasan dataran konkrit sekolah rendah yang lasak. Lantunan sederhana dan bunyi dentingan logam yang nyaring.',
    arenaRadius: 6.0,
    surface: {
      friction: 0.48,
      restitution: 0.32,
      linearDamping: 0.42,
      angularDamping: 0.6,
      acoustic: 'concrete',
      rollingResistance: 0.38,
    },
    skyTopColor: '#2c3059',
    skyBottomColor: '#f59e6b',
    fogColor: '#3f3a52',
    sunColor: '#ffd089',
    sunIntensity: 2.75,
    sunPosition: [13, 8.2, -15],
    ambientColor: '#6b5368',
    ambientIntensity: 0.96,
    previewGradient: 'linear-gradient(135deg, #312e81 0%, #9a3412 58%, #fb923c 100%)',
  },
  {
    id: 'tanah_lapang',
    name: 'Tanah Lapang',
    subtitle: 'Tanah liat merah & rumput tepi padang',
    description:
      'Padang terbuka dengan tanah keras semula jadi dan batu kerikil di sekeliling. Sesuai untuk tembakan jarak jauh.',
    arenaRadius: 6.2,
    surface: {
      friction: 0.64,
      restitution: 0.2,
      linearDamping: 0.68,
      angularDamping: 0.82,
      acoustic: 'dirt',
      rollingResistance: 0.65,
    },
    skyTopColor: '#432344',
    skyBottomColor: '#f97316',
    fogColor: '#4e3038',
    sunColor: '#ffa95c',
    sunIntensity: 2.75,
    sunPosition: [15, 6.8, -16],
    ambientColor: '#7c3f34',
    ambientIntensity: 0.92,
    previewGradient: 'linear-gradient(135deg, #581c87 0%, #c2410c 55%, #fbbf24 100%)',
  },
  {
    id: 'simen',
    name: 'Lantai Simen',
    subtitle: 'Simen licin beranda & kantin lama',
    description:
      'Permukaan simen licin beranda rumah atau kantin. Ceper meluncur laju—perlulah kawal kuasa jentikan dengan cermat!',
    arenaRadius: 5.8,
    surface: {
      friction: 0.28,
      restitution: 0.38,
      linearDamping: 0.22,
      angularDamping: 0.35,
      acoustic: 'cement',
      rollingResistance: 0.2,
    },
    skyTopColor: '#2f2745',
    skyBottomColor: '#f59e0b',
    fogColor: '#3d2e3b',
    sunColor: '#ffbe73',
    sunIntensity: 2.6,
    sunPosition: [12, 7.8, -15],
    ambientColor: '#6d4c41',
    ambientIntensity: 0.98,
    previewGradient: 'linear-gradient(135deg, #3730a3 0%, #b45309 60%, #fcd34d 100%)',
  },
  {
    id: 'kelas',
    name: 'Dalam Kelas',
    subtitle: 'Lantai kelas kelabu • Meja murid & papan hitam',
    description:
      'Gelanggang di dalam bilik darjah sekolah dengan ciri geseran dan kawalan lantai yang sama seperti Halaman Rumah Kampung.',
    arenaRadius: 5.8,
    surface: {
      friction: 0.78,
      restitution: 0.15,
      linearDamping: 0.88,
      angularDamping: 1.05,
      acoustic: 'concrete',
      rollingResistance: 0.92,
    },
    skyTopColor: '#94a3b8',
    skyBottomColor: '#64748b',
    fogColor: '#1e222a',
    sunColor: '#fff1d6',
    sunIntensity: 1.65,
    sunPosition: [-10, 14, 7],
    ambientColor: '#4b5563',
    ambientIntensity: 0.78,
    previewGradient: 'linear-gradient(135deg, #1e293b 0%, #334155 58%, #475569 100%)',
  },
];

/** Dedicated indoor classroom arena used by default in Online 1v1 & VS Friends matches. */
export const ONLINE_CLASSROOM_ARENA: ArenaDefinition = ARENAS[4];

export function getArena(id: ArenaId): ArenaDefinition {
  return ARENAS.find((a) => a.id === id) ?? ARENAS[0];
}

/** Picks a random arena across all available maps for synced Online / VS Friends matches. */
export function pickRandomOnlineArenaId(rng: () => number = Math.random): ArenaId {
  const raw = Math.floor(rng() * ARENAS.length);
  const idx = Math.max(0, Math.min(ARENAS.length - 1, Number.isFinite(raw) ? raw : 0));
  return ARENAS[idx].id;
}
