// Preview social data for the PC Start Menu (friends rail, club roster, collapsible chat).

export const DEMO_FRIENDS = [
  {
    id: 'fr_akashi',
    name: 'Akashi',
    clubTag: 'MGB',
    presetId: 'dida',
    status: 'menu',
    detail: 'В меню · готов к 3×3',
    rankName: 'Алмаз',
    pts: 1580
  },
  {
    id: 'fr_offender',
    name: 'Offender',
    clubTag: 'MGB',
    presetId: 'kerzhakov',
    status: 'menu',
    detail: 'В меню',
    rankName: 'Платина',
    pts: 1365
  },
  {
    id: 'fr_deep',
    name: 'deepexsense',
    clubTag: 'ARS',
    presetId: 'buffon',
    status: 'match',
    detail: '3×3 Рейтинг · 02:14',
    rankName: 'Золото',
    pts: 1210
  },
  {
    id: 'fr_henaro',
    name: 'Хенаро',
    clubTag: 'MGB',
    presetId: 'buffon',
    status: 'lobby',
    detail: 'Лобби: Вечерняя 3×3',
    rankName: 'Золото',
    pts: 1140
  },
  {
    id: 'fr_ingan',
    name: 'ingannamorte',
    clubTag: '',
    presetId: 'dida',
    status: 'menu',
    detail: 'В меню',
    rankName: 'Серебро',
    pts: 1030
  },
  {
    id: 'fr_strdj',
    name: 'Strдж',
    clubTag: 'ARS',
    presetId: 'custom',
    status: 'offline',
    detail: 'Был 2 ч назад',
    rankName: 'Платина',
    pts: 1410
  },
  {
    id: 'fr_voron',
    name: 'ВОРОН',
    clubTag: '',
    presetId: 'kerzhakov',
    status: 'offline',
    detail: 'Был вчера',
    rankName: 'Серебро',
    pts: 960
  }
];

export const DEMO_CLUB = {
  name: 'Арсенал МСК',
  tag: 'MGB',
  rating: 1480,
  rankPos: 14,
  members: [
    {
      id: 'fr_akashi',
      name: 'Akashi',
      presetId: 'dida',
      roleGroup: 'leader',
      roleLabel: 'Капитан',
      status: 'menu',
      detail: 'В меню · 1580 PTS'
    },
    {
      id: 'fr_offender',
      name: 'Offender',
      presetId: 'kerzhakov',
      roleGroup: 'main',
      roleLabel: 'Основа',
      status: 'menu',
      detail: 'В меню · 1365 PTS'
    },
    {
      id: 'fr_henaro',
      name: 'Хенаро',
      presetId: 'buffon',
      roleGroup: 'main',
      roleLabel: 'Основа',
      status: 'lobby',
      detail: 'Лобби · 1140 PTS'
    },
    {
      id: 'cl_opornik',
      name: 'Опорник',
      presetId: 'buffon',
      roleGroup: 'main',
      roleLabel: 'Основа',
      status: 'match',
      detail: '3×3 · 01:48'
    },
    {
      id: 'cl_mane',
      name: 'Mane',
      presetId: 'custom',
      roleGroup: 'reserve',
      roleLabel: 'Запас',
      status: 'offline',
      detail: 'Не в сети'
    },
    {
      id: 'cl_smolov',
      name: 'Фёдор Смолов',
      presetId: 'kerzhakov',
      roleGroup: 'reserve',
      roleLabel: 'Запас',
      status: 'offline',
      detail: 'Не в сети'
    }
  ]
};

export const INITIAL_CHAT_MESSAGES = {
  world: [
    { id: 'w1', time: '15:42', clubTag: 'ARS', author: 'deepexsense', text: 'Кто 3×3 рейтинг? Нужен защитник от 1100 PTS' },
    { id: 'w2', time: '15:44', clubTag: '', author: 'ВОРОН', text: 'В открытой комнате «Вечерняя» осталось одно место' },
    { id: 'w3', time: '15:47', clubTag: 'MGB', author: 'Akashi', text: 'Готовы к скриму после катки, пишите в пати' }
  ],
  club: [
    { id: 'c1', time: '15:30', clubTag: 'MGB', author: 'Akashi', text: 'Сегодня в 20:00 собираем основу на рейтинговый стрик' },
    { id: 'c2', time: '15:45', clubTag: 'MGB', author: 'Offender', text: 'Я уже в меню, закидывайте инвайт' }
  ],
  party: [
    { id: 'p1', time: '15:48', clubTag: '', author: 'Система', system: true, text: 'Пригласите 1 или 2 друзей из списка слева — рейтинг 3×3 доступен в соло или полной тройкой.' }
  ]
};
