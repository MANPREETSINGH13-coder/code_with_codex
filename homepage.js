const menuButton = document.querySelector('.menu-button');
const navigation = document.querySelector('#nav-links');
function closeMenu() { navigation.classList.remove('open'); menuButton.setAttribute('aria-expanded', 'false'); }
menuButton.addEventListener('click', () => { const open = navigation.classList.toggle('open'); menuButton.setAttribute('aria-expanded', String(open)); });
navigation.querySelectorAll('a').forEach(link => link.addEventListener('click', closeMenu));
document.addEventListener('keydown', event => { if (event.key === 'Escape' && navigation.classList.contains('open')) { closeMenu(); menuButton.focus(); } });
const roles = {
 doctor: {icon:'✚', title:'More space to focus on care.', description:'Manage availability, review appointment requests and follow your consultation queue.', items:['Doctor availability management','Appointment approval','Consultation queue visibility']},
 reception: {icon:'◷', title:'Keep the day moving smoothly.', description:'Coordinate arrivals, register walk-ins and guide patients through the live queue.', items:['Walk-in registration','Queue and token management','Appointment coordination']},
 admin: {icon:'▦', title:'Bring hospital operations together.', description:'Use dedicated hospital and network administrator workspaces to coordinate your teams.', items:['Hospital administrator workspace','Network administrator workspace','Role-based access']}
};
document.querySelectorAll('[data-role]').forEach(button => button.addEventListener('click', () => {
 const role=roles[button.dataset.role];
 document.querySelectorAll('[data-role]').forEach(item => {const selected=item===button;item.classList.toggle('active',selected);item.setAttribute('aria-pressed',String(selected));});
 document.querySelector('#role-icon').textContent=role.icon;
 document.querySelector('#role-title').textContent=role.title;
 document.querySelector('#role-description').textContent=role.description;
 document.querySelector('#role-list').replaceChildren(...role.items.map(text=>{const li=document.createElement('li');li.textContent=text;return li;}));
}));
