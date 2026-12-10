// Preserve the public navigation function used by the handbook buttons.
function handbookGoTo(id) {
    const destination = document.getElementById(id);
    if (!destination) return;
    if (window.prepareHandbookNavigation) window.prepareHandbookNavigation(id);
    destination.scrollIntoView({
        behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth',
        block: 'start'
    });
}

$(document).ready(function () {
    const body = document.getElementById('handbookBody');
    const menu = document.getElementById('handbookMenu');
    const items = document.getElementById('handbookMenuItems');
    const header = document.querySelector('.header');
    if (!body || !menu || !items) return;
    const mobile = window.matchMedia('(max-width: 650px)');
    const sections = Array.from(items.querySelectorAll('.menu_item1[aria-controls]'));
    const destinations = Array.from(body.querySelectorAll('[id]')).map(heading => ({
        heading,
        button: document.getElementById(heading.id + 'Menu')
    })).filter(item => item.button && menu.contains(item.button));
    let previousActive = null;
    let frame = 0;
    let anchorOffset = 86;

    function updateOffsets() {
        const headerHeight = header ? Math.ceil(header.getBoundingClientRect().height) : 0;
        const top = headerHeight + 10;
        // On narrow screens the sticky navigation is above the reading pane.
        anchorOffset = top + (mobile.matches ? Math.ceil(menu.getBoundingClientRect().height) : 0) + 12;
        document.body.style.setProperty('--handbook-header-height', `${headerHeight}px`);
        document.body.style.setProperty('--handbook-sticky-top', `${top}px`);
        document.body.style.setProperty('--handbook-anchor-offset', `${anchorOffset}px`);
    }

    function revealMenuItem(button) {
        const box = items.getBoundingClientRect();
        const row = button.getBoundingClientRect();
        if (row.top < box.top) items.scrollTop -= box.top - row.top;
        else if (row.bottom > box.bottom) items.scrollTop += row.bottom - box.bottom;
    }

    function markActive(item) {
        if (!item) return;
        // Scroll tracking never expands a group. Highlight its section instead
        // when the current subsection is in a collapsed group.
        const submenu = item.button.closest('.handbook-submenu');
        const button = submenu?.hidden ? submenu.parentElement.querySelector('.menu_item1') : item.button;
        if (!button || previousActive === button) return;
        destinations.forEach(({button}) => {
            button.classList.remove('active');
            button.removeAttribute('aria-current');
        });
        button.classList.add('active');
        button.setAttribute('aria-current', 'location');
        previousActive = button;
        revealMenuItem(button);
    }

    function getActiveMenuItem() {
        if (!destinations.length) return;
        const doc = document.scrollingElement || document.documentElement;
        if (doc.scrollHeight > doc.clientHeight && doc.scrollTop + doc.clientHeight >= doc.scrollHeight - 3) {
            markActive(destinations[destinations.length - 1]);
            return;
        }
        let active = destinations[0];
        for (const item of destinations) {
            if (item.heading.getBoundingClientRect().top <= anchorOffset + 2) active = item;
            else break;
        }
        markActive(active);
    }

    function scheduleActive() {
        if (frame) return;
        frame = requestAnimationFrame(() => { frame = 0; getActiveMenuItem(); });
    }

    function prepareNavigation(id) {
        const button = document.getElementById(id + 'Menu');
        if (button?.classList.contains('menu_item1')) {
            const open = button.getAttribute('aria-expanded') === 'false';
            sections.forEach(section => {
                const expanded = section === button && open;
                section.setAttribute('aria-expanded', String(expanded));
                document.getElementById(section.getAttribute('aria-controls')).hidden = !expanded;
            });
        }
        updateOffsets();
        markActive(destinations.find(item => item.heading.id === id));
        scheduleActive();
    }

    function onResize() { updateOffsets(); scheduleActive(); }
    function onLoad() { updateOffsets(); scheduleActive(); }

    window.prepareHandbookNavigation = prepareNavigation;
    window.addEventListener('scroll', scheduleActive, {passive:true});
    window.addEventListener('resize', onResize, {passive:true});
    window.addEventListener('hashchange', onLoad);
    window.addEventListener('load', onLoad);
    mobile.addEventListener('change', onResize);
    const observer = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(onResize) : null;
    if (header) observer?.observe(header);
    observer?.observe(menu);
    observer?.observe(body);
    updateOffsets();
    // Correct initial deep links for the measured fixed-header offset, without
    // opening their parent group unless the reader clicks a section.
    if (location.hash) {
        let id;
        try { id = decodeURIComponent(location.hash.slice(1)); } catch (_) { id = ''; }
        const target = destinations.find(item => item.heading.id === id);
        if (target) target.heading.scrollIntoView({behavior:'instant', block:'start'});
    }
    getActiveMenuItem();

    window.cleanupHandbookScrollHandler = () => {
        window.removeEventListener('scroll', scheduleActive);
        window.removeEventListener('resize', onResize);
        window.removeEventListener('hashchange', onLoad);
        window.removeEventListener('load', onLoad);
        mobile.removeEventListener('change', onResize);
        observer?.disconnect();
        if (frame) cancelAnimationFrame(frame);
        frame = 0;
        if (window.prepareHandbookNavigation === prepareNavigation) delete window.prepareHandbookNavigation;
    };
});
