// AX-HRP HRM 인사행정 화면 동작(출퇴근 타각, 급여 정산, 사원 필터)을 처리한다.
setInterval(() => {
  const clock = document.getElementById('clock-display');
  if (clock) clock.textContent = new Date().toTimeString().split(' ')[0];
}, 1000);

async function punchAttendance(type) {
  const r = await hrpFetch('/attendance/punch', {
    method: 'POST',
    body: JSON.stringify({ empNo: 'EMP-2026-005', punchType: type === 'IN' ? 'CHECK_IN' : 'CHECK_OUT', workType: 'OFFICE' })
  });
  alert(r.ok ? `[근태 기록 성공]\n${r.body.punchType} · ${r.body.timestamp}` : `근태 기록 실패\n${r.reason}`);
}

async function triggerErpPayrollSlip() {
  const r = await hrpFetch('/payroll/settle', { method: 'POST', body: JSON.stringify({ paymentYm: '2026-11', autoCreateErpSlip: true }) });
  alert(r.ok ? `급여 정산 완료\n전표번호 ${r.body.erpSlipNo || '미발행'}` : `급여 정산 실패\n${r.reason}`);
}

function filterEmp(dept) {
  alert(dept + ' 부서 임직원 필터가 적용되었습니다.');
}

// 임직원 명부를 AX-HRP API로 채운다. 토큰 없음·오류 시 기존 정적 행을 유지한다.
async function loadEmployees() {
  const tbody = document.getElementById('emp-table-body');
  if (!tbody) return;
  const r = await hrpFetch('/employees').catch(() => null);
  if (!r || !r.ok || !Array.isArray(r.body.data)) return;
  const statusLabel = { ACTIVE: ['재직중', 'ok'] };
  tbody.replaceChildren(...r.body.data.map((e) => {
    const tr = document.createElement('tr');
    const [label, cls] = statusLabel[e.status] || [e.status, 'warn'];
    [e.empNo, e.name, e.deptCode, e.positionTitle, e.email, e.hireDate].forEach((v, i) => {
      const td = document.createElement('td');
      if (i === 0) { const s = document.createElement('strong'); s.textContent = v; td.append(s); } else td.textContent = v ?? '';
      tr.append(td);
    });
    const td = document.createElement('td'); const pill = document.createElement('span');
    pill.className = `pill ${cls}`; pill.textContent = label; td.append(pill); tr.append(td);
    return tr;
  }));
}
document.addEventListener('DOMContentLoaded', loadEmployees);
window.addEventListener('ax:token', loadEmployees);
