// AX-HRP 인사 명부 API 조회와 본인 출퇴근 타각 화면을 담당한다.
setInterval(() => {
  const clock = document.getElementById('clock-display');
  if (clock) clock.textContent = new Date().toTimeString().split(' ')[0];
}, 1000);

async function loadEmployees() {
  const body = document.getElementById('emp-table-body');
  body.replaceChildren();
  const result = await hrpFetch('/employees');
  if (!result.ok) {
    const row = body.insertRow();
    row.insertCell().colSpan = 7;
    row.cells[0].textContent = result.reason;
    return;
  }
  const employees = result.body.data || [];
  if (!employees.length) {
    const row = body.insertRow();
    row.insertCell().colSpan = 7;
    row.cells[0].textContent = '등록된 임직원이 없습니다.';
    return;
  }
  employees.forEach(emp => {
    const row = body.insertRow();
    [emp.empNo, emp.name, emp.deptCode, emp.positionTitle, emp.email, emp.hireDate, emp.status].forEach(value => {
      row.insertCell().textContent = value || '—';
    });
  });
}

function initPunch() {
  const empNo = window.AX_USER?.empNo;
  const enabled = Boolean(window.AX_ACCESS_TOKEN && empNo);
  document.getElementById('punch-identity').textContent = enabled
    ? `본인 사번 ${empNo} · 출퇴근 기록은 서버에서 본인 여부를 검증합니다.`
    : '로그인 계정과 사번 연결이 필요합니다. HRP 관리자에게 문의하세요.';
  document.getElementById('punch-in').disabled = !enabled;
  document.getElementById('punch-out').disabled = !enabled;
}

async function punchAttendance(type) {
  const empNo = window.AX_USER?.empNo;
  if (!window.AX_ACCESS_TOKEN || !empNo) return initPunch();
  const result = await hrpFetch('/attendance/punch', {
    method: 'POST',
    body: JSON.stringify({ empNo, punchType: type === 'IN' ? 'CHECK_IN' : 'CHECK_OUT', workType: 'OFFICE' })
  });
  alert(result.ok ? `근태 기록 성공 · ${result.body.timestamp}` : `근태 기록 실패 · ${result.reason}`);
}

function showRowMessage(body, columns, message) {
  body.replaceChildren();
  const row = body.insertRow();
  row.insertCell().colSpan = columns;
  row.cells[0].textContent = message;
}

async function loadOrgTree() {
  const root = document.getElementById('org-tree');
  root.replaceChildren();
  root.textContent = '조회 중입니다.';
  const params = new URLSearchParams();
  const company = document.getElementById('org-company').value.trim();
  const plant = document.getElementById('org-plant').value.trim();
  if (company) params.set('company', company);
  if (plant) params.set('plant', plant);
  const result = await hrpFetch('/org/tree' + (params.size ? '?' + params : ''));
  root.replaceChildren();
  if (!result.ok) { root.textContent = result.reason; return; }
  const companies = result.body.data || [];
  if (!companies.length) { root.textContent = '조회 가능한 조직이 없습니다. 회사·사업장 참조 정보가 등록됐는지 확인하세요.'; return; }
  const makeBranch = (label, children) => {
    const details = document.createElement('details');
    details.open = true;
    const summary = document.createElement('summary');
    summary.textContent = label;
    details.appendChild(summary);
    children.forEach(child => details.appendChild(child));
    return details;
  };
  companies.forEach(companyNode => {
    const plants = companyNode.children.map(plantNode => {
      const depts = plantNode.children.map(deptNode =>
        makeBranch(deptNode.deptName + ' (' + deptNode.deptCode + ') · ' + deptNode.headcount + '명',
          deptNode.children.map(emp => {
            const row = document.createElement('p');
            row.textContent = emp.empNo + ' · ' + emp.name + ' · ' + emp.positionTitle;
            return row;
          }))
      );
      return makeBranch(plantNode.plantCode, depts);
    });
    root.appendChild(makeBranch(companyNode.companyCode, plants));
  });
}

async function loadAssignments() {
  const body = document.getElementById('assignments-body');
  showRowMessage(body, 6, '조회 중입니다.');
  const result = await hrpFetch('/assignments');
  if (!result.ok) return showRowMessage(body, 6, result.reason);
  const records = result.body.data || [];
  if (!records.length) return showRowMessage(body, 6, '발령 이력이 없습니다.');
  body.replaceChildren();
  records.forEach(item => {
    const row = body.insertRow();
    [item.effectiveDate, item.empNo, item.assignmentType, item.fromDeptCode, item.toDeptCode, item.status]
      .forEach(value => { row.insertCell().textContent = value || '—'; });
  });
}

function initAssignments() {
  const form = document.getElementById('assignment-form');
  const admin = Boolean(window.AX_ACCESS_TOKEN && window.AX_USER?.roles?.includes('hrp:admin'));
  document.getElementById('assignment-submit').disabled = !admin;
  document.getElementById('assignment-result').textContent = admin ? '발령 정보 입력 후 기록하세요.' : 'HRP 관리자 로그인이 필요합니다.';
  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (!admin) return;
    const fields = Object.fromEntries(new FormData(form));
    if (!fields.toCompanyCode) delete fields.toCompanyCode;
    if (!fields.toPlantCode) delete fields.toPlantCode;
    const result = await hrpFetch('/assignments', {
      method: 'POST',
      headers: { 'Idempotency-Key': crypto.randomUUID() },
      body: JSON.stringify(fields)
    });
    document.getElementById('assignment-result').textContent = result.ok
      ? '발령 기록 완료 · ' + result.body.data.status
      : '발령 기록 실패 · ' + result.reason;
    if (result.ok) { form.reset(); loadAssignments(); loadEmployees(); loadOrgTree(); }
  });
}

window.addEventListener('load', () => {
  loadEmployees(); loadOrgTree(); loadAssignments(); initPunch(); initAssignments();
});
