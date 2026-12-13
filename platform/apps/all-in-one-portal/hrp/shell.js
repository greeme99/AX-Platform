// AX-HRP 4대 탭(GNB)과 LNB 하위 메뉴 전환, 활성 메뉴 표시를 담당한다.
const HRP_MENU = {
  home: { title: 'HR 홈', group: 'HR 홈', items: [['home-todo', '할 일'], ['home-summary', '요약']] },
  hrm: { title: 'HRM 인사행정', group: '인사행정', items: [['hrm-org', '인사·조직'], ['hrm-att', '근태·휴가'], ['hrm-pay', '급여·계약']] },
  hrd: { title: 'HRD 인재육성', group: '인재육성', items: [['hrd-eval', '목표·평가'], ['hrd-edu', '교육·자격'], ['hrd-cdp', '역량·경력']] },
  ana: { title: 'HR 애널리틱스', group: '애널리틱스', items: [['ana-dash', '대시보드']] }
};

function openMenu(top, sub) {
  const menu = HRP_MENU[top];
  if (!menu) return;
  const pane = sub || menu.items[0][0];
  const label = menu.items.find(([id]) => id === pane)?.[1] || menu.title;

  document.querySelectorAll('.ep-nav .tab-btn').forEach(b => {
    const on = b.dataset.top === top;
    b.classList.toggle('active', on);
    if (on) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current');
  });

  const nav = document.getElementById('hrp-lnb');
  nav.innerHTML = `<div class="nav-group-title">${menu.group}</div>`;
  menu.items.forEach(([id, text]) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.textContent = text;
    btn.classList.toggle('active', id === pane);
    btn.onclick = () => openMenu(top, id);
    nav.appendChild(btn);
  });

  document.querySelectorAll('.tab-pane').forEach(p => p.classList.toggle('active', p.id === 'pane-' + pane));
  document.querySelector('header.ep-header').dataset.axCurrentMenu = `${menu.title} > ${label}`;
  history.replaceState(null, '', `#${top}/${pane}`);
}

function openFromHash() {
  const [top, sub] = location.hash.slice(1).split('/');
  openMenu(HRP_MENU[top] ? top : 'home', HRP_MENU[top]?.items.some(([id]) => id === sub) ? sub : undefined);
}

window.addEventListener('popstate', openFromHash);
openFromHash();
