import { MOVEMENT_PRESETS, CONTACT_PRESETS } from './gameplay.js';
import { renderPlayerShowcaseCanvas } from './renderer.js';
import { DEMO_FRIENDS, DEMO_CLUB, INITIAL_CHAT_MESSAGES } from './social_data.js';
import {
  loadProfile,
  saveProfile,
  resetProfileStats,
  addCustomRoom,
  getRankInfo
} from './profile.js';

const MODE_LABELS = {
  ranked_3v3: '3×3 Рейтинг',
  '3v3': '3×3',
  '2v2': '2×2',
  '1v1': '1×1',
  solo: 'Тренировка'
};

const FORMAT_CAPACITY = {
  '1v1': 1,
  '2v2': 2,
  '3v3': 3
};

function initialsFromProfile(name, presetId) {
  if (presetId === 'kerzhakov') return 'КР';
  if (presetId === 'buffon') return 'БФ';
  if (presetId === 'dida') return 'ДД';
  const clean = String(name || '').replace(/[^\p{L}\p{N}]/gu, '');
  return clean.slice(0, 2).toUpperCase() || 'ИГ';
}

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function formatClock(seconds) {
  const s = Math.max(0, Math.round(seconds || 0));
  const mm = String(Math.floor(s / 60)).padStart(2, '0');
  const ss = String(s % 60).padStart(2, '0');
  return `${mm}:${ss}`;
}

function nowTimeHHMM() {
  const d = new Date();
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

function statusDotClass(status) {
  if (status === 'match') return 'status-match';
  if (status === 'lobby') return 'status-lobby';
  if (status === 'offline') return 'status-offline';
  return 'status-online';
}

export function createUI(callbacks) {
  const profile = loadProfile();
  let blindMode = false;
  let roleTimer = null;
  let selectedRole = 'bot';
  let pendingRoleConfig = null;
  let toastTimer = null;

  let activeSocialTab = 'friends';
  let friendSearchQuery = '';
  let partyMembers = []; // up to 2 invited teammates
  let activePlayTab = profile.settings.playTab === 'rooms'
    ? 'ranked'
    : (profile.settings.playTab || 'ranked');
  let chatExpanded = false;
  let activeChatChannel = 'world';
  let roomFormatFilter = 'all';
  let roomSearchQuery = '';

  const chatHistory = {
    world: INITIAL_CHAT_MESSAGES.world.map(m => ({ ...m })),
    club: INITIAL_CHAT_MESSAGES.club.map(m => ({ ...m })),
    party: INITIAL_CHAT_MESSAGES.party.map(m => ({ ...m }))
  };

  const $ = id => document.getElementById(id);

  const menuLayer = $('menu-layer');
  const devDrawer = $('dev-drawer');
  const matchBar = $('match-bar');
  const roleOverlay = $('role-overlay');
  const pauseOverlay = $('pause-overlay');
  const postmatchOverlay = $('postmatch-overlay');
  const roomsOverlay = $('rooms-overlay');
  const profileOverlay = $('profile-overlay');
  const skinStubOverlay = $('skin-stub-overlay');
  const chatDock = $('chat-dock');
  const uiToast = $('ui-toast');

  const movementSelect = $('movement-preset');
  const contactSelect = $('contact-preset');
  const blindToggle = $('blind-ab');
  const doubleKickChk = $('prevent-double-kick');

  movementSelect.value = MOVEMENT_PRESETS[profile.settings.movementPreset]
    ? profile.settings.movementPreset
    : 'new';
  contactSelect.value = CONTACT_PRESETS[profile.settings.contactPreset]
    ? profile.settings.contactPreset
    : 'm8_e15_r120';
  doubleKickChk.checked = profile.settings.preventDoubleKick !== false;

  function showToast(message) {
    if (!uiToast) return;
    uiToast.textContent = message;
    uiToast.classList.remove('hidden');
    if (toastTimer !== null) clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      uiToast.classList.add('hidden');
      toastTimer = null;
    }, 2200);
  }

  function partySize() {
    return 1 + partyMembers.length;
  }

  function isInParty(memberId) {
    return partyMembers.some(m => m.id === memberId);
  }

  function togglePartyMember(member) {
    if (!member || member.status === 'offline') return;
    if (isInParty(member.id)) {
      partyMembers = partyMembers.filter(m => m.id !== member.id);
      chatHistory.party.push({
        id: 'sys_' + Date.now(),
        time: nowTimeHHMM(),
        author: 'Система',
        system: true,
        text: `${member.name} покинул(а) группу.`
      });
    } else {
      if (partyMembers.length >= 2) {
        showToast('В группе уже максимум игроков (3/3)');
        return;
      }
      partyMembers = [
        ...partyMembers,
        {
          id: member.id,
          name: member.name,
          clubTag: member.clubTag || '',
          presetId: member.presetId || 'custom'
        }
      ];
      chatHistory.party.push({
        id: 'sys_' + Date.now(),
        time: nowTimeHHMM(),
        author: 'Система',
        system: true,
        text: `${member.name} присоединился(лась) к группе (${partySize()}/3).`
      });
    }
    renderSocialRail();
    renderCenterShowcase();
    syncPlayDock();
    renderChat();
  }

  function renderAvatarTarget(canvas, img) {
    if (!canvas || !img) return;
    const useCustom = profile.avatarMode === 'custom' && Boolean(profile.avatarDataUrl);
    if (useCustom) {
      canvas.classList.add('hidden');
      img.classList.remove('hidden');
      if (img.getAttribute('src') !== profile.avatarDataUrl) {
        img.src = profile.avatarDataUrl;
      }
      return;
    }
    img.classList.add('hidden');
    canvas.classList.remove('hidden');
    renderPlayerShowcaseCanvas(canvas, profile.theme, {
      name: profile.name,
      presetId: profile.presetId,
      team: 'blue',
      clubTag: profile.clubTag,
      fit: 'badge'
    });
  }

  function renderProfileAvatars() {
    renderAvatarTarget($('hud-avatar-canvas'), $('hud-avatar-img'));
    renderAvatarTarget($('profile-avatar-canvas'), $('profile-avatar-img'));
  }

  // ==================== PROFILE HUD & MODAL ====================
  function refreshHudAndProfile() {
    const rank = getRankInfo(profile.pts);
    const fullName = profile.clubTag ? `[${profile.clubTag}] ${profile.name}` : profile.name;

    $('hud-player-name').textContent = fullName;
    const pts = profile.pts.toLocaleString('ru-RU');
    $('hud-pts-label').textContent = pts;
    $('profile-pts').textContent = pts + ' PTS';
    $('profile-rank-text').textContent = rank.name;
    $('hud-profile-btn').title = 'Профиль · ' + rank.name;

    $('profile-name-input').value = profile.name;
    $('profile-club-input').value = profile.clubTag;

    const effectiveAvatarMode = profile.avatarMode === 'custom' && Boolean(profile.avatarDataUrl)
      ? 'custom'
      : 'skin';
    for (const btn of $('profile-avatar-mode-group').querySelectorAll('[data-avatar-mode]')) {
      btn.classList.toggle('active', btn.dataset.avatarMode === effectiveAvatarMode);
    }
    $('profile-avatar-clear-btn').classList.toggle('hidden', !profile.avatarDataUrl);

    for (const groupId of ['profile-preset-group', 'skin-stub-preset-group']) {
      for (const btn of $(groupId).querySelectorAll('[data-preset]')) {
        btn.classList.toggle('active', btn.dataset.preset === profile.presetId);
      }
    }

    renderProfileAvatars();
    renderProfileStats();
    renderCenterShowcase();
    renderClubPane();
  }

  function renderProfileStats() {
    const labels = [
      ['3v3_ranked', '3×3 Рейтинг'],
      ['3v3', '3×3'],
      ['2v2', '2×2'],
      ['1v1', '1×1'],
      ['custom', 'Лобби']
    ];
    $('profile-stats-body').innerHTML = labels.map(([key, title]) => {
      const b = profile.stats[key] || {
        matches: 0, wins: 0, losses: 0, goals: 0, assists: 0, saves: 0, mvps: 0
      };
      return `<tr>
        <td>${title}</td>
        <td>${b.matches}</td>
        <td>${b.wins}/${b.losses}</td>
        <td>${b.goals}</td>
        <td>${b.assists}</td>
        <td>${b.saves}</td>
        <td>${b.mvps}</td>
      </tr>`;
    }).join('');
  }

  // ==================== CENTER SKIN SHOWCASE & PARTY SLOTS ====================
  function renderPartySlot(slotEl, member) {
    if (!slotEl) return;
    if (!member) {
      slotEl.innerHTML = `
        <button type="button" class="party-empty-btn" title="Пригласить игрока из списка друзей" aria-label="Пригласить игрока"></button>
      `;
      slotEl.querySelector('.party-empty-btn').addEventListener('click', () => {
        switchSocialTab('friends');
        $('friends-search').focus();
        showToast('Нажмите «+» напротив друга в сети, чтобы позвать в пати');
      });
      return;
    }

    const displayName = member.clubTag ? `[${member.clubTag}] ${member.name}` : member.name;
    slotEl.innerHTML = `
      <div class="party-filled-card">
        <canvas class="party-mini-canvas" width="132" height="132"></canvas>
        <button type="button" class="party-kick-btn" title="Убрать из группы">✕</button>
        <span class="party-slot-caption" title="${escapeHtml(displayName)}">${escapeHtml(member.name)}</span>
      </div>
    `;
    drawMate(slotEl, member);
    slotEl.querySelector('.party-kick-btn').addEventListener('click', () => togglePartyMember(member));
  }

  function drawMate(slotEl, member) {
    renderPlayerShowcaseCanvas(slotEl.querySelector('.party-mini-canvas'), profile.theme, {
      name: member.name,
      presetId: member.presetId,
      team: 'blue',
      clubTag: member.clubTag
    });
  }

  function drawHero() {
    renderPlayerShowcaseCanvas($('showcase-canvas'), profile.theme, {
      name: profile.name,
      presetId: profile.presetId,
      team: 'blue',
      clubTag: profile.clubTag
    });
  }

  // The hero scales with the viewport and expanded chat. Keep its backing
  // resolution in sync without rebuilding the party buttons on resize.
  new ResizeObserver(([entry]) => {
    if (entry.contentRect.width) drawHero();
  }).observe($('showcase-canvas'));

  new ResizeObserver(([entry]) => {
    if (entry.contentRect.width) renderProfileAvatars();
  }).observe($('hud-avatar-slot'));

  for (const [index, slot] of [$('party-slot-1'), $('party-slot-2')].entries()) {
    new ResizeObserver(() => {
      if (partyMembers[index] && slot.clientWidth) drawMate(slot, partyMembers[index]);
    }).observe(slot);
  }

  function renderCenterShowcase() {
    const fullName = profile.clubTag ? `[${profile.clubTag}] ${profile.name}` : profile.name;
    $('center-player-name').textContent = fullName;
    $('center-player-name').title = fullName;
    drawHero();

    renderPartySlot($('party-slot-1'), partyMembers[0] || null);
    renderPartySlot($('party-slot-2'), partyMembers[1] || null);

    const count = partySize();
    $('party-status-pill').textContent = count === 1
      ? 'Соло · 1/3'
      : count === 2
        ? 'Группа · 2/3'
        : 'Полная тройка · 3/3';
  }

  // ==================== LEFT SOCIAL RAIL (FRIENDS / CLUB) ====================
  function switchSocialTab(tab) {
    activeSocialTab = tab === 'club' ? 'club' : 'friends';
    $('social-tab-friends').classList.toggle('active', activeSocialTab === 'friends');
    $('social-tab-club').classList.toggle('active', activeSocialTab === 'club');
    $('social-tab-friends').setAttribute('aria-selected', String(activeSocialTab === 'friends'));
    $('social-tab-club').setAttribute('aria-selected', String(activeSocialTab === 'club'));
    $('social-pane-friends').classList.toggle('hidden', activeSocialTab !== 'friends');
    $('social-pane-club').classList.toggle('hidden', activeSocialTab !== 'club');
  }

  function renderSocialRow(person, { isClub = false } = {}) {
    const offline = person.status === 'offline';
    const inParty = isInParty(person.id);
    const initials = initialsFromProfile(person.name, person.presetId);
    const tagHtml = person.clubTag && !isClub
      ? `<span class="social-tag">[${escapeHtml(person.clubTag)}]</span>`
      : '';

    const canInvite = !offline;
    const canWatch = person.status === 'match' || person.status === 'lobby';
    const inviteLabel = inParty ? '✓' : '+';
    const inviteTitle = inParty ? 'Убрать из группы' : 'Пригласить в группу';

    return `
      <div class="social-row ${offline ? 'is-offline' : ''}" data-person-id="${escapeHtml(person.id)}">
        <div class="social-avatar">
          <span>${escapeHtml(initials)}</span>
          <span class="status-dot ${statusDotClass(person.status)}"></span>
        </div>
        <div class="social-info">
          <div class="social-name" title="${escapeHtml(person.name)}">${tagHtml}${escapeHtml(person.name)}</div>
          <div class="social-detail" title="${escapeHtml(person.detail)}">${escapeHtml(person.detail)}</div>
        </div>
        <div class="social-actions">
          ${canWatch ? `<button type="button" class="social-action-btn social-watch-btn" aria-label="Наблюдать за игрой ${escapeHtml(person.name)}" title="Наблюдать">
            <svg viewBox="0 0 20 16" aria-hidden="true">
              <path d="M1 8Q10 -4 19 8Q10 20 1 8Z" fill="#fffbe8" stroke="#103206" stroke-width="1.5" stroke-linejoin="round"/>
              <circle cx="10" cy="8" r="3.6" fill="#103206"/>
              <circle cx="11.3" cy="6.8" r="1.15" fill="#fffbe8"/>
            </svg>
          </button>` : ''}
          ${canInvite ? `<button type="button" class="social-action-btn social-invite-btn ${inParty ? 'in-party' : ''}" aria-label="${inviteTitle} · ${escapeHtml(person.name)}" title="${inviteTitle}">${inviteLabel}</button>` : ''}
        </div>
      </div>
    `;
  }

  function renderFriendsPane() {
    const query = friendSearchQuery.trim().toLowerCase();
    const onlineFriends = DEMO_FRIENDS.filter(f => f.status !== 'offline');
    $('friends-online-count').textContent = String(onlineFriends.length);

    const filtered = DEMO_FRIENDS.filter(f =>
      !query ||
      f.name.toLowerCase().includes(query) ||
      (f.clubTag || '').toLowerCase().includes(query)
    );
    const online = filtered.filter(f => f.status !== 'offline');
    const offline = filtered.filter(f => f.status === 'offline');

    const parts = [];
    if (online.length) {
      parts.push(`<div class="rail-section-label">В сети · ${online.length}</div>`);
      parts.push(...online.map(f => renderSocialRow(f)));
    }
    if (offline.length) {
      parts.push(`<div class="rail-section-label">Не в сети · ${offline.length}</div>`);
      parts.push(...offline.map(f => renderSocialRow(f)));
    }
    if (!parts.length) {
      parts.push('<div class="rail-section-label">Никого не найдено</div>');
    }

    const list = $('friends-list');
    list.innerHTML = parts.join('');
    bindSocialRowActions(list, DEMO_FRIENDS);
  }

  function renderClubPane() {
    const clubTag = profile.clubTag || DEMO_CLUB.tag;
    const onlineCount = DEMO_CLUB.members.filter(m => m.status !== 'offline').length;
    $('club-online-count').textContent = clubTag;

    $('club-summary-card').innerHTML = `
      <div class="club-badge-block">
        <span class="club-emblem">[${escapeHtml(clubTag)}]</span>
        <div style="min-width:0;">
          <div class="club-meta-name">${escapeHtml(DEMO_CLUB.name)}</div>
          <div class="club-meta-sub">${DEMO_CLUB.rating} PTS · Топ-${DEMO_CLUB.rankPos}</div>
        </div>
      </div>
      <span class="rail-count">${onlineCount}/${DEMO_CLUB.members.length}</span>
    `;

    const groups = [
      ['leader', 'Руководство'],
      ['main', 'Основа'],
      ['reserve', 'Запас']
    ];
    const parts = [];
    for (const [key, label] of groups) {
      const members = DEMO_CLUB.members.filter(m => m.roleGroup === key);
      if (!members.length) continue;
      parts.push(`<div class="rail-section-label">${label}</div>`);
      parts.push(...members.map(m => renderSocialRow(m, { isClub: true })));
    }

    const list = $('club-members-list');
    list.innerHTML = parts.join('');
    bindSocialRowActions(list, DEMO_CLUB.members);
  }

  function bindSocialRowActions(container, sourceList) {
    for (const btn of container.querySelectorAll('.social-invite-btn')) {
      btn.addEventListener('click', () => {
        const id = btn.closest('.social-row')?.dataset.personId;
        const person = sourceList.find(p => p.id === id);
        if (person) togglePartyMember(person);
      });
    }
    for (const btn of container.querySelectorAll('.social-watch-btn')) {
      btn.addEventListener('click', () => {
        const id = btn.closest('.social-row')?.dataset.personId;
        const person = sourceList.find(p => p.id === id);
        showToast(`Наблюдение за ${person?.name || 'игроком'} будет доступно после подключения сервера`);
      });
    }
  }

  function renderSocialRail() {
    renderFriendsPane();
    renderClubPane();
  }

  // ==================== COLLAPSIBLE BOTTOM CHAT ====================
  // Keep the latest message in view as the console changes height,
  // unless the player scrolled up to read older messages.
  const messages = $('chat-messages');
  let followChat = true;
  messages.addEventListener('scroll', () => {
    followChat = messages.scrollHeight - messages.clientHeight - messages.scrollTop < 2;
  });
  new ResizeObserver(() => {
    if (chatExpanded && followChat) messages.scrollTop = messages.scrollHeight;
  }).observe(messages);

  function renderChat() {
    chatDock.classList.toggle('expanded', chatExpanded);
    chatDock.classList.toggle('collapsed', !chatExpanded);
    $('chat-toggle-btn').textContent = chatExpanded ? '▼' : '▲';
    $('chat-toggle-btn').setAttribute('aria-expanded', String(chatExpanded));

    for (const btn of chatDock.querySelectorAll('.chat-ch-btn')) {
      const selected = btn.dataset.chatChannel === activeChatChannel;
      btn.classList.toggle('active', selected);
      btn.setAttribute('aria-selected', String(selected));
    }

    const list = chatHistory[activeChatChannel] || [];
    const last = list[list.length - 1];
    if (last) {
      const prefix = last.system ? '' : `${last.author}: `;
      $('chat-preview-text').textContent = `${prefix}${last.text}`;
    } else {
      $('chat-preview-text').textContent = 'Сообщений пока нет';
    }

    messages.innerHTML = list.map(m => {
      if (m.system) {
        return `<div class="chat-msg chat-msg-system"><span class="chat-time">${escapeHtml(m.time)}</span>${escapeHtml(m.text)}</div>`;
      }
      const tag = m.clubTag ? `[${escapeHtml(m.clubTag)}] ` : '';
      return `<div class="chat-msg"><span class="chat-time">${escapeHtml(m.time)}</span><span class="chat-author">${tag}${escapeHtml(m.author)}:</span><span>${escapeHtml(m.text)}</span></div>`;
    }).join('');
    followChat = true;
    if (chatExpanded) messages.scrollTop = messages.scrollHeight;
  }

  function setChatExpanded(expanded, focusInput = false) {
    chatExpanded = Boolean(expanded);
    if (chatExpanded) $('chat-unread-dot').classList.add('hidden');
    renderChat();
    if (chatExpanded && focusInput) {
      $('chat-input').focus();
    }
  }

  // ==================== 4-TAB PLAY DOCK ====================
  const modeToggle = $('mode-toggle');
  function setModePicker(open) {
    modeToggle.setAttribute('aria-expanded', String(open));
    $('mode-picker').classList.toggle('hidden', !open);
  }

  modeToggle.addEventListener('click', () => setModePicker($('mode-picker').classList.contains('hidden')));

  function syncPlayDock() {
    const count = partySize();

    for (const tabBtn of document.querySelectorAll('.play-tab')) {
      const selected = tabBtn.dataset.playTab === activePlayTab;
      tabBtn.classList.toggle('active', selected);
      tabBtn.setAttribute('aria-selected', String(selected));
    }
    for (const pane of document.querySelectorAll('.play-pane')) {
      pane.classList.toggle('hidden', pane.dataset.playPane !== activePlayTab);
    }

    for (const chk of document.querySelectorAll('.defender-sync-chk')) {
      chk.checked = profile.settings.defenderSelect !== false;
    }

    $('ranked-duo-warning').classList.toggle('hidden', count !== 2);

    // Unranked format constraints by current party size
    if (FORMAT_CAPACITY[profile.settings.unrankedFormat] < count) {
      profile.settings.unrankedFormat = count >= 3 ? '3v3' : '2v2';
      saveProfile(profile);
    }
    for (const btn of $('seg-unranked-format').querySelectorAll('.seg-btn')) {
      const cap = FORMAT_CAPACITY[btn.dataset.value] || 3;
      btn.disabled = cap < count;
      btn.classList.toggle('active', btn.dataset.value === profile.settings.unrankedFormat);
    }
    $('unranked-defender-wrap').style.display = profile.settings.unrankedFormat === '3v3' ? 'inline-flex' : 'none';

    // Bots pane controls
    const botsFmt = profile.settings.botsFormat || '3v3';
    for (const btn of $('seg-bots-format').querySelectorAll('.seg-btn')) {
      btn.classList.toggle('active', btn.dataset.value === botsFmt);
    }
    const solo = botsFmt === 'solo';
    if (solo) profile.settings.participation = 'human';
    for (const btn of $('seg-participation').querySelectorAll('.seg-btn')) {
      btn.disabled = solo && btn.dataset.value === 'bots';
      btn.classList.toggle('active', btn.dataset.value === profile.settings.participation);
    }
    for (const btn of $('seg-duration').querySelectorAll('.seg-btn')) {
      btn.classList.toggle('active', Number(btn.dataset.value) === Number(profile.settings.duration));
    }
    const showBotsDef = botsFmt === '3v3' && profile.settings.participation === 'human';
    $('bots-defender-wrap').style.display = showBotsDef ? 'inline-flex' : 'none';

    // Rooms summary
    const roomCount = (profile.customRooms || []).length;
    $('rooms-count-label').textContent = `${roomCount} комн.`;

    const format = activePlayTab === 'ranked' ? '3v3'
      : activePlayTab === 'unranked' ? profile.settings.unrankedFormat : botsFmt;
    const activeTabEl = document.querySelector('.play-tab.active');
    const mode = (activeTabEl.querySelector('.play-tab-label') || activeTabEl).textContent.trim();
    $('mode-summary-title').textContent = activePlayTab === 'rooms' ? mode
      : format === 'solo' ? 'Тренировка' : mode + ' · ' + format.replace('v', '×');

    // Primary CTA button state
    const playBtn = $('play-btn');
    if (activePlayTab === 'rooms') {
      playBtn.textContent = 'СПИСОК ЛОББИ';
      playBtn.disabled = false;
      playBtn.title = 'Открыть список пользовательских комнат';
    } else if (activePlayTab === 'ranked' && count === 2) {
      playBtn.textContent = 'НУЖЕН 3-Й ИГРОК';
      playBtn.disabled = true;
      playBtn.title = 'В рейтинговый 3×3 можно войти в соло (1/3) или полной тройкой (3/3)';
    } else {
      playBtn.textContent = 'ИГРАТЬ';
      playBtn.disabled = false;
      playBtn.title = '';
    }

  }

  // ==================== ROOMS BROWSER MODAL ====================
  function renderRooms() {
    const query = roomSearchQuery.trim().toLowerCase();
    const rooms = (profile.customRooms || []).filter(r => {
      if (roomFormatFilter !== 'all' && r.format !== roomFormatFilter) return false;
      if (query && !r.name.toLowerCase().includes(query)) return false;
      return true;
    });

    const list = $('room-list');
    if (!rooms.length) {
      list.innerHTML = '<div style="padding:14px;text-align:center;font-weight:700;color:#5c5342;">Комнаты не найдены</div>';
      return;
    }

    list.innerHTML = rooms.map(r => {
      const minLabel = Math.round((r.duration || 300) / 60);
      const formatLabel = r.format === '1v1' ? '1×1' : r.format === '2v2' ? '2×2' : '3×3';
      const lockBadge = r.locked ? '<span class="mini-badge" title="С паролем">🔒</span>' : '';
      const clubBadge = r.clubMatch ? '<span class="mini-badge" style="background:#b45309;">Клуб</span>' : '';
      return `
        <div class="room-row" data-room-id="${escapeHtml(r.id)}">
          <div>${escapeHtml(r.name)}<span class="room-badges">${lockBadge}${clubBadge}</span></div>
          <div>${formatLabel}</div>
          <div>${minLabel} мин</div>
          <div>${escapeHtml(r.playersLabel || '1/6')}</div>
          <button type="button" class="mb-btn mb-btn-lime room-join-btn" style="padding:5px 12px;font-size:12px;">В игру</button>
        </div>
      `;
    }).join('');

    for (const btn of list.querySelectorAll('.room-join-btn')) {
      btn.addEventListener('click', () => {
        const row = btn.closest('.room-row');
        const room = profile.customRooms.find(x => x.id === row?.dataset.roomId);
        if (!room) return;
        closeAllMenuModals();
        launchMatchFromConfig({
          format: room.format,
          human: room.human !== false,
          seconds: room.duration || 300,
          ranked: false,
          goldenGoal: false,
          isCustom: true,
          roomName: room.name
        });
      });
    }
  }

  function openMenuModal(overlayEl) {
    closeAllMenuModals();
    overlayEl.classList.remove('hidden');
    if (overlayEl === profileOverlay) {
      renderProfileAvatars();
    }
  }

  function closeAllMenuModals() {
    roomsOverlay.classList.add('hidden');
    profileOverlay.classList.add('hidden');
    skinStubOverlay.classList.add('hidden');
  }

  function handleEscape() {
    if (!devDrawer.classList.contains('hidden')) {
      toggleDevDrawer(false);
      return true;
    }
    if (!roomsOverlay.classList.contains('hidden') ||
        !profileOverlay.classList.contains('hidden') ||
        !skinStubOverlay.classList.contains('hidden')) {
      closeAllMenuModals();
      return true;
    }
    if (!$('mode-picker').classList.contains('hidden')) {
      setModePicker(false);
      modeToggle.focus();
      return true;
    }
    if (chatExpanded) {
      setChatExpanded(false);
      return true;
    }
    return false;
  }

  function openChatOnEnter() {
    const modalOpen =
      !roomsOverlay.classList.contains('hidden') ||
      !profileOverlay.classList.contains('hidden') ||
      !skinStubOverlay.classList.contains('hidden');
    if (modalOpen) return false;
    setChatExpanded(true, true);
    return true;
  }

  // ==================== DEV / MATCH / POST-MATCH ====================
  function toggleDevDrawer(force) {
    const show = force === undefined ? devDrawer.classList.contains('hidden') : Boolean(force);
    devDrawer.classList.toggle('hidden', !show);
  }

  function setBlindMode(enabled) {
    blindMode = enabled;
    blindToggle.setAttribute('aria-pressed', String(enabled));
    blindToggle.textContent = enabled ? 'Раскрыть A/B' : 'Слепой A/B';
    const configs = [
      [movementSelect, MOVEMENT_PRESETS],
      [contactSelect, CONTACT_PRESETS]
    ];
    for (const [select, presets] of configs) {
      const selected = select.value;
      const options = [...select.options];
      if (enabled) {
        if (Math.random() < 0.5) options.reverse();
        options.forEach((opt, i) => {
          opt.textContent = `Вариант ${i ? 'B' : 'A'}`;
          select.appendChild(opt);
        });
      } else {
        const order = Object.keys(presets);
        options.sort((a, b) => order.indexOf(a.value) - order.indexOf(b.value));
        options.forEach((opt) => {
          opt.textContent = presets[opt.value].label;
          select.appendChild(opt);
        });
      }
      select.value = selected;
    }
  }

  function clearRoleTimer() {
    if (roleTimer !== null) {
      clearInterval(roleTimer);
      roleTimer = null;
    }
  }

  function startRoleSelect(cfg) {
    clearRoleTimer();
    pendingRoleConfig = cfg;
    selectedRole = 'bot';
    for (const card of roleOverlay.querySelectorAll('.role-card')) {
      card.classList.toggle('active', card.dataset.role === selectedRole);
    }
    let remainingMs = 5000;
    $('role-timer-text').textContent = '5 с';
    $('role-timer-bar').style.width = '100%';
    callbacks.onSetScreen('role_select');

    roleTimer = setInterval(() => {
      remainingMs -= 100;
      const sec = Math.max(0, Math.ceil(remainingMs / 1000));
      $('role-timer-text').textContent = `${sec} с`;
      $('role-timer-bar').style.width = `${Math.max(0, (remainingMs / 5000) * 100)}%`;
      if (remainingMs <= 0) {
        confirmRoleSelection();
      }
    }, 100);
  }

  function confirmRoleSelection() {
    clearRoleTimer();
    if (!pendingRoleConfig) return;
    const cfg = pendingRoleConfig;
    pendingRoleConfig = null;
    callbacks.onStartMatch({ ...cfg, defenderRole: selectedRole });
  }

  function launchMatchFromConfig(baseCfg) {
    const physicsOpts = getPhysicsOptions();
    const cfg = {
      ...baseCfg,
      ...physicsOpts,
      humanName: profile.name || 'Вы',
      humanPresetId: profile.presetId,
      humanClubTag: profile.clubTag
    };
    const needRolePick = cfg.format === '3v3' && cfg.human && profile.settings.defenderSelect !== false;
    if (needRolePick) {
      startRoleSelect(cfg);
    } else {
      callbacks.onStartMatch({
        ...cfg,
        defenderRole: cfg.format === '3v3' && cfg.ranked ? 'auto' : null
      });
    }
  }

  function getPhysicsOptions() {
    return {
      movementPreset: movementSelect.value,
      contact: contactSelect.value,
      preventDoubleKick: doubleKickChk.checked
    };
  }

  function setScreen(state) {
    menuLayer.classList.toggle('hidden', state !== 'menu');
    matchBar.classList.toggle('hidden', state !== 'playing');
    roleOverlay.classList.toggle('hidden', state !== 'role_select');
    pauseOverlay.classList.toggle('hidden', state !== 'paused');
    postmatchOverlay.classList.toggle('hidden', state !== 'finished');
    if (state !== 'menu') {
      setModePicker(false);
      closeAllMenuModals();
    } else {
      renderCenterShowcase();
    }
    if (state !== 'role_select') clearRoleTimer();
  }

  function showPostMatch(match, summary, ptsResult) {
    const { score, human, decidedInOvertime, ranked, format } = match;
    const won = score.blue > score.red;
    const draw = score.blue === score.red;

    $('pm-title').textContent = draw
      ? 'НИЧЬЯ'
      : human
        ? (won ? 'ПОБЕДА!' : 'ПОРАЖЕНИЕ')
        : (won ? 'ПОБЕДА СИНИХ' : 'ПОБЕДА КРАСНЫХ');

    const parts = [ranked ? '3×3 Рейтинг' : (MODE_LABELS[format] || format)];
    if (decidedInOvertime) parts.push('Золотой гол');
    $('pm-subtitle').textContent = parts.join(' · ');
    $('pm-score-red').textContent = String(score.red);
    $('pm-score-blue').textContent = String(score.blue);

    const showPtsStrip = Boolean(ranked && human && format !== 'solo');
    $('pm-pts-strip').classList.toggle('hidden', !showPtsStrip);
    if (showPtsStrip) {
      const deltaEl = $('pm-pts-delta');
      if (ptsResult.ptsDelta > 0) {
        deltaEl.textContent = `+${ptsResult.ptsDelta} PTS`;
        deltaEl.style.color = '#a3e635';
      } else if (ptsResult.ptsDelta < 0) {
        deltaEl.textContent = `${ptsResult.ptsDelta} PTS`;
        deltaEl.style.color = '#f87171';
      } else {
        deltaEl.textContent = '';
      }

      const rank = ptsResult.rankAfter || getRankInfo(profile.pts);
      $('pm-rank-label').textContent = rank.tier === 7
        ? `${rank.name} · ${profile.pts} PTS`
        : `${rank.name} · ${profile.pts} / ${rank.nextPts} PTS`;
      $('pm-rank-bar').style.width = `${Math.round(rank.progress * 100)}%`;
    }

    const allRows = [...(summary?.blue || []), ...(summary?.red || [])];
    $('pm-table-body').innerHTML = allRows.map(r => {
      const rowCls = r.team === 'blue' ? 'pm-row-blue' : 'pm-row-red';
      const defBadge = r.role === 'defender' ? ' <span title="Защитник">🛡</span>' : '';
      const mvpBadge = summary?.mvpId === r.id ? ' <span class="mini-badge" style="background:#eab308;color:#141d24;">★ MVP</span>' : '';
      return `
        <tr class="${rowCls}">
          <td>${escapeHtml(r.name)}${defBadge}${mvpBadge}</td>
          <td>${r.goals}</td>
          <td>${r.assists}</td>
          <td>${r.saves}</td>
          <td>${r.interceptions}</td>
          <td>${r.ownGoals}</td>
          <td>${r.rating.toFixed(1)}</td>
        </tr>
      `;
    }).join('');

    const goalsLog = summary?.goalsLog || [];
    const timeline = $('pm-goals-timeline');
    timeline.classList.toggle('hidden', !goalsLog.length);
    if (!goalsLog.length) {
      timeline.innerHTML = '';
    } else {
      timeline.innerHTML = goalsLog.map(g => {
        const tm = g.overtime ? `ОТ +${formatClock(g.seconds)}` : formatClock(g.seconds);
        const sideDot = g.scoringTeam === 'blue' ? '🔵' : '🔴';
        let desc = 'Гол';
        if (g.kind === 'goal') {
          desc = `${escapeHtml(g.scorerName || 'Игрок')}${g.assistName ? ` + ${escapeHtml(g.assistName)}` : ''}`;
        } else if (g.kind === 'own_goal') {
          desc = `Автогол: ${escapeHtml(g.ownGoalPlayerName || '')}`;
        }
        return `<span class="pm-goal-chip">${sideDot} ${tm} · ${desc}</span>`;
      }).join('');
    }

    refreshHudAndProfile();
    syncPlayDock();
  }

  // ==================== EVENT BINDINGS ====================
  $('hud-profile-btn').addEventListener('click', () => openMenuModal(profileOverlay));
  $('close-profile-btn').addEventListener('click', closeAllMenuModals);
  $('center-skin-btn').addEventListener('click', () => openMenuModal(skinStubOverlay));
  $('close-skin-stub-btn').addEventListener('click', closeAllMenuModals);
  $('skin-stub-done-btn').addEventListener('click', closeAllMenuModals);
  $('close-rooms-btn').addEventListener('click', closeAllMenuModals);

  for (const backdrop of [roomsOverlay, profileOverlay, skinStubOverlay]) {
    backdrop.addEventListener('click', (e) => {
      if (e.target === backdrop) closeAllMenuModals();
    });
  }

  $('leaderboard-stub-btn').addEventListener('click', () => {
    showToast('Таблица лидеров будет доступна в следующем обновлении');
  });
  $('add-friend-btn').addEventListener('click', () => {
    showToast('Поиск и добавление друзей появятся после подключения аккаунтов');
  });
  $('club-details-btn').addEventListener('click', () => {
    showToast('Расширенная страница клуба и поиск кланов планируются позже');
  });

  // Social rail tabs & search
  $('social-tab-friends').addEventListener('click', () => switchSocialTab('friends'));
  $('social-tab-club').addEventListener('click', () => switchSocialTab('club'));
  $('friends-search').addEventListener('input', (e) => {
    friendSearchQuery = e.target.value;
    renderFriendsPane();
  });

  // Chat bindings
  // The painted speech bubbles, preview and arrow share the same control.
  chatDock.querySelector('.chat-header').addEventListener('click', (event) => {
    if (event.target.closest('.chat-ch-btn')) return;
    setChatExpanded(!chatExpanded, !chatExpanded);
  });
  for (const btn of chatDock.querySelectorAll('.chat-ch-btn')) {
    btn.addEventListener('click', () => {
      activeChatChannel = btn.dataset.chatChannel;
      if (!chatExpanded) setChatExpanded(true, true);
      else renderChat();
    });
  }
  $('chat-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const input = $('chat-input');
    const text = input.value.trim();
    if (!text) return;
    chatHistory[activeChatChannel].push({
      id: 'msg_' + Date.now(),
      time: nowTimeHHMM(),
      clubTag: profile.clubTag || '',
      author: profile.name || 'Игрок',
      text
    });
    input.value = '';
    renderChat();
  });

  // Play dock tabs & controls
  for (const tabBtn of document.querySelectorAll('.play-tab')) {
    tabBtn.addEventListener('click', () => {
      const tab = tabBtn.dataset.playTab;
      activePlayTab = tab;
      if (tab === 'rooms') {
        syncPlayDock();
        renderRooms();
        openMenuModal(roomsOverlay);
        return;
      }
      profile.settings.playTab = tab;
      saveProfile(profile);
      syncPlayDock();
    });
  }

  for (const btn of $('seg-unranked-format').querySelectorAll('.seg-btn')) {
    btn.addEventListener('click', () => {
      if (btn.disabled) return;
      profile.settings.unrankedFormat = btn.dataset.value;
      saveProfile(profile);
      syncPlayDock();
    });
  }

  for (const btn of $('seg-bots-format').querySelectorAll('.seg-btn')) {
    btn.addEventListener('click', () => {
      profile.settings.botsFormat = btn.dataset.value;
      saveProfile(profile);
      syncPlayDock();
    });
  }

  for (const btn of $('seg-participation').querySelectorAll('.seg-btn')) {
    btn.addEventListener('click', () => {
      if (btn.disabled) return;
      profile.settings.participation = btn.dataset.value;
      saveProfile(profile);
      syncPlayDock();
    });
  }

  for (const btn of $('seg-duration').querySelectorAll('.seg-btn')) {
    btn.addEventListener('click', () => {
      profile.settings.duration = Number(btn.dataset.value);
      saveProfile(profile);
      syncPlayDock();
    });
  }

  for (const chk of document.querySelectorAll('.defender-sync-chk')) {
    chk.addEventListener('change', () => {
      profile.settings.defenderSelect = chk.checked;
      saveProfile(profile);
      syncPlayDock();
    });
  }

  $('open-rooms-modal-btn').addEventListener('click', () => {
    renderRooms();
    openMenuModal(roomsOverlay);
  });

  $('open-create-room-btn').addEventListener('click', () => {
    renderRooms();
    openMenuModal(roomsOverlay);
    $('create-room-form').classList.remove('hidden');
    $('room-name-input').focus();
  });

  $('play-btn').addEventListener('click', () => {
    if (activePlayTab === 'rooms') {
      renderRooms();
      openMenuModal(roomsOverlay);
      return;
    }
    if (activePlayTab === 'ranked') {
      if (partySize() === 2) return;
      launchMatchFromConfig({
        format: '3v3',
        human: true,
        seconds: 300,
        ranked: true,
        goldenGoal: true,
        isCustom: false
      });
      return;
    }
    if (activePlayTab === 'unranked') {
      launchMatchFromConfig({
        format: profile.settings.unrankedFormat || '3v3',
        human: true,
        seconds: 300,
        ranked: false,
        goldenGoal: false,
        isCustom: false
      });
      return;
    }
    const botsFmt = profile.settings.botsFormat || '3v3';
    launchMatchFromConfig({
      format: botsFmt,
      human: botsFmt === 'solo' || profile.settings.participation === 'human',
      seconds: Number(profile.settings.duration) || 300,
      ranked: false,
      goldenGoal: false,
      isCustom: false
    });
  });

  // Rooms modal bindings
  $('toggle-create-room').addEventListener('click', () => {
    $('create-room-form').classList.toggle('hidden');
  });

  $('rooms-search-input').addEventListener('input', (e) => {
    roomSearchQuery = e.target.value;
    renderRooms();
  });

  for (const btn of $('rooms-format-filter').querySelectorAll('.seg-btn')) {
    btn.addEventListener('click', () => {
      roomFormatFilter = btn.dataset.value;
      for (const b of $('rooms-format-filter').querySelectorAll('.seg-btn')) {
        b.classList.toggle('active', b === btn);
      }
      renderRooms();
    });
  }

  $('create-room-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const room = addCustomRoom(profile, {
      name: $('room-name-input').value,
      format: $('room-format-select').value,
      duration: Number($('room-duration-select').value),
      human: $('room-human-chk').checked,
      locked: $('room-lock-chk').checked,
      clubMatch: $('room-club-chk').checked
    });
    renderRooms();
    $('create-room-form').classList.add('hidden');
    closeAllMenuModals();
    syncPlayDock();
    launchMatchFromConfig({
      format: room.format,
      human: room.human,
      seconds: room.duration,
      ranked: false,
      goldenGoal: false,
      isCustom: true,
      roomName: room.name
    });
  });

  // Profile & Skin Stub bindings
  $('profile-name-input').addEventListener('input', (e) => {
    const val = e.target.value.trim().slice(0, 18);
    profile.name = val || 'Игрок';
    saveProfile(profile);
    refreshHudAndProfile();
  });

  $('profile-club-input').addEventListener('input', (e) => {
    profile.clubTag = e.target.value.trim().toUpperCase().slice(0, 5);
    saveProfile(profile);
    refreshHudAndProfile();
  });

  for (const groupId of ['profile-preset-group', 'skin-stub-preset-group']) {
    for (const btn of $(groupId).querySelectorAll('[data-preset]')) {
      btn.addEventListener('click', () => {
        profile.presetId = btn.dataset.preset;
        saveProfile(profile);
        refreshHudAndProfile();
      });
    }
  }

  for (const btn of $('profile-avatar-mode-group').querySelectorAll('[data-avatar-mode]')) {
    btn.addEventListener('click', () => {
      const mode = btn.dataset.avatarMode;
      if (mode === 'custom' && !profile.avatarDataUrl) {
        $('profile-avatar-file').click();
        return;
      }
      profile.avatarMode = mode === 'custom' ? 'custom' : 'skin';
      saveProfile(profile);
      refreshHudAndProfile();
    });
  }

  $('profile-avatar-upload-btn').addEventListener('click', () => {
    $('profile-avatar-file').click();
  });

  $('profile-avatar-clear-btn').addEventListener('click', () => {
    profile.avatarDataUrl = null;
    profile.avatarMode = 'skin';
    saveProfile(profile);
    refreshHudAndProfile();
    showToast('Аватарка удалена');
  });

  $('profile-avatar-file').addEventListener('change', (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    if (!file.type.startsWith('image/')) {
      showToast('Не удалось загрузить изображение');
      return;
    }
    const reader = new FileReader();
    reader.onerror = () => showToast('Не удалось загрузить изображение');
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => showToast('Не удалось загрузить изображение');
      img.onload = () => {
        const size = 192;
        const cropCanvas = document.createElement('canvas');
        cropCanvas.width = size;
        cropCanvas.height = size;
        const cctx = cropCanvas.getContext('2d');
        if (!cctx) {
          showToast('Не удалось загрузить изображение');
          return;
        }
        const side = Math.min(img.naturalWidth || img.width, img.naturalHeight || img.height);
        const sx = Math.max(0, ((img.naturalWidth || img.width) - side) * 0.5);
        const sy = Math.max(0, ((img.naturalHeight || img.height) - side) * 0.5);
        cctx.drawImage(img, sx, sy, side, side, 0, 0, size, size);
        let dataUrl = cropCanvas.toDataURL('image/webp', 0.86);
        if (!dataUrl.startsWith('data:image/webp')) {
          dataUrl = cropCanvas.toDataURL('image/jpeg', 0.86);
        }
        profile.avatarDataUrl = dataUrl;
        profile.avatarMode = 'custom';
        saveProfile(profile);
        refreshHudAndProfile();
        showToast('Аватарка обновлена');
      };
      img.src = String(reader.result || '');
    };
    reader.readAsDataURL(file);
  });

  $('reset-stats-btn').addEventListener('click', () => {
    resetProfileStats(profile);
    refreshHudAndProfile();
    syncPlayDock();
  });

  // Dev drawer bindings
  $('toggle-dev-btn').addEventListener('click', () => toggleDevDrawer());
  $('close-dev-btn').addEventListener('click', () => toggleDevDrawer(false));
  blindToggle.addEventListener('click', () => setBlindMode(!blindMode));

  for (const el of [movementSelect, contactSelect, doubleKickChk]) {
    el.addEventListener('change', () => {
      profile.settings.movementPreset = movementSelect.value;
      profile.settings.contactPreset = contactSelect.value;
      profile.settings.preventDoubleKick = doubleKickChk.checked;
      saveProfile(profile);
      callbacks.onPhysicsChange();
    });
  }

  // Fullscreen toggle
  $('fullscreen-btn').addEventListener('click', () => {
    if (!document.fullscreenElement) {
      document.documentElement.requestFullscreen?.().catch(() => {});
    } else {
      document.exitFullscreen?.().catch(() => {});
    }
  });

  // Role selection bindings
  for (const card of roleOverlay.querySelectorAll('.role-card')) {
    card.addEventListener('click', () => {
      selectedRole = card.dataset.role;
      for (const c of roleOverlay.querySelectorAll('.role-card')) {
        c.classList.toggle('active', c.dataset.role === selectedRole);
      }
    });
  }
  $('role-confirm-btn').addEventListener('click', confirmRoleSelection);

  // In-match bar & pause modal bindings
  $('inmatch-restart-btn').addEventListener('click', () => callbacks.onRestart());
  $('inmatch-pause-btn').addEventListener('click', () => callbacks.onPause());

  $('pause-resume-btn').addEventListener('click', () => callbacks.onResume());
  $('pause-restart-btn').addEventListener('click', () => callbacks.onRestart());
  $('pause-dev-btn').addEventListener('click', () => toggleDevDrawer());
  $('pause-menu-btn').addEventListener('click', () => callbacks.onReturnMenu());

  // Post-match modal bindings
  $('pm-menu-btn').addEventListener('click', () => callbacks.onReturnMenu());
  $('pm-rematch-btn').addEventListener('click', () => callbacks.onRestart());

  refreshHudAndProfile();
  renderSocialRail();
  syncPlayDock();
  renderRooms();
  renderChat();

  return {
    profile,
    getPhysicsOptions,
    setScreen,
    showPostMatch,
    toggleDevDrawer,
    isDevDrawerOpen: () => !devDrawer.classList.contains('hidden'),
    handleEscape,
    openChatOnEnter
  };
}
