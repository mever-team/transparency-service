/* Transparent AI — repository browsing and filters.
 * Existing backend: POST /transparency/cards, grouped GET option lists.
 * Property filters use raw parameter counts and the energy scale. */
$(function () {
    'use strict';
    const $topic = $('#topic');
    const $tbody = $('#resultsTable tbody');
    const $sidebar = $('#filter-sidebar');
    const $modal = $('#filters');
    const $grid = $('#model-category-grid');
    const $extras = $('#sidebar-extra-filters');
    const $more = $('#filter-more');
    const $localOnly = $('#filter-local-only');
    const $error = $('#search-error');
    const $pagination = $('#model-pagination');
    const $pageButtons = $('#model-page-buttons');
    const PAGE_SIZE = 6;
    const tabs = ['task', 'type', 'properties'];
    let currentTab = 'task', previousFocus = null;
    let currentPage = 1, pageCount = 0;
    const optionGroups = {task: [], type: []};
    const optionErrors = {task: false, type: false};
    const optionReady = {task: false, type: false};
    const emptyState = () => ({task: [], type: [], info: 0, eco: 0, parameters: '', base_only: false, local_only: false});
    let applied = emptyState();
    let draft = emptyState();
    let timer, request = null, requestId = 0;
    let cardTemplate = null;
    const countFormat = new Intl.NumberFormat();

    const $baseOnly = $('#filter-base-only');
    const $allModels = $sidebar.find('[data-show-all]');

    // Eco score = 100 - energy / 2, so a minimum eco score becomes a maximum energy.
    // Existing task/type arrays and info (percent string) remain unchanged.
    function propertyPayload(state) {
        const properties = {};
        if (state.info > 0) properties.info = String(state.info);
        if (state.eco > 0) properties.energy = (100 - Number(state.eco)) * 2; // maximum energy, 0–200
        if (state.parameters !== '') properties.parameters = Number(state.parameters); // maximum raw count
        if (state.base_only) properties.base_only = true;
        // Backend must support this boolean; keep false/Any omitted like base_only.
        if (state.local_only) properties.local_only = true;
        return properties;
    }
    function payload() {
        const data = {query: String($topic.val() || '').trim(), page: currentPage, page_size: PAGE_SIZE};
        // API contract: OR within each array, AND between filter kinds.
        // Preserve the arrays so the backend can filter before pagination.
        for (const key of ['task', 'type']) if (applied[key].length) data[key] = applied[key].slice();
        return Object.assign(data, propertyPayload(applied));
    }
    function hasFilters() {
        return applied.task.length || applied.type.length || applied.info > 0 || applied.eco > 0 || applied.parameters !== '' || applied.base_only || applied.local_only;
    }
    function copyState(state) { return {...state, task: state.task.slice(), type: state.type.slice()}; }
    function icon(name) { return $('<i>', {class: 'fa-solid ' + name, 'aria-hidden': 'true'}); }
    function updateView() {
        $allModels.attr('aria-pressed', String(!hasFilters()));
    }
    function parseGroups(data) {
        if (!Array.isArray(data)) throw new Error('Invalid options response');
        const groups = [];
        let group = null;
        for (const item of data) {
            if (typeof item !== 'string' || !item.trim()) continue;
            if (item.startsWith('#')) {
                group = {name: item.slice(1).trim(), values: []};
                groups.push(group);
            } else {
                if (!group) { group = {name: '', values: []}; groups.push(group); }
                if (!group.values.includes(item)) group.values.push(item);
            }
        }
        return groups.filter(group => group.values.length);
    }
    const categoryIcons = {'multimodal':'fa-shapes', 'computer vision':'fa-image', 'natural language processing':'fa-language', 'audio':'fa-wave-square', 'tabular':'fa-table', 'reinforcement learning':'fa-robot', 'other':'fa-ellipsis'};
    function loadOptions(key) {
        return $.getJSON('/transparency/options/overview/' + key).then(data => {
            optionGroups[key] = parseGroups(data);
            optionReady[key] = true;
            optionErrors[key] = false;
        }).catch(() => { optionErrors[key] = true; optionReady[key] = true; }).then(() => {
            if (key === 'task') renderCategories();
            renderExtras();
            if ($modal.hasClass('modal--active')) renderOptions(key);
        });
    }
    function renderCategories() {
        $grid.empty();
        optionGroups.task.forEach((group, i) => {
            if (!group.name) return;
            const glyph = categoryIcons[group.name.toLowerCase()] || 'fa-layer-group';
            $('<button>', {type:'button', class:'model-category', 'data-category':i, 'aria-pressed':'false'})
                .append(icon(glyph), $('<span>').text(group.name), $('<i>', {class:'fa-solid category-state', 'aria-hidden':'true'})).appendTo($grid);
        });
        $('#category-status').text(optionErrors.task ? 'Task categories could not be loaded. Retry in More.' : !optionReady.task ? 'Loading task categories…' : '');
        updateCategoryChecks();
    }
    function hasCustomFilters() {
        const task = applied.task;
        const singleDomain = optionGroups.task.some(group => group.name &&
            group.values.length === task.length && group.values.every(value => task.includes(value)));
        return (task.length > 0 && !singleDomain) || applied.type.length > 0 ||
            applied.info > 0 || applied.eco > 0 || applied.parameters !== '';
    }
    function updateCategoryChecks() {
        const selected = new Set(applied.task);
        $grid.find('[data-category]').each(function () {
            const group = optionGroups.task[Number(this.dataset.category)];
            const all = group.values.every(v => selected.has(v));
            const some = group.values.some(v => selected.has(v));
            $(this).attr('aria-pressed', all ? 'true' : some ? 'mixed' : 'false')
                .find('.category-state').toggleClass('fa-check', all).toggleClass('fa-minus', some && !all);
        });
    }
    function parameterLabel(value) {
        for (const [unit, scale] of [['T',1e12], ['B',1e9], ['M',1e6], ['K',1e3]]) if (Number(value) >= scale) return `${Number((Number(value)/scale).toPrecision(6))}${unit}`;
        return countFormat.format(Number(value));
    }
    function renderExtras() {
        $extras.empty();
        const add = (tab, label, glyph) => {
            $('<button>', {type:'button', class:'model-category sidebar-extra-filter', 'data-edit-tab':tab, title:'Adjust ' + label})
                .append(icon(glyph), $('<span>').text(label), icon('fa-check').addClass('category-state')).appendTo($extras);
        };
        const custom = hasCustomFilters();
        $grid.prop('hidden', custom);
        $('#category-status').prop('hidden', custom);
        // A custom selection gets one summary box per filter kind.
        // Values in each box are alternatives (OR), not separate requirements.
        if (custom && applied.task.length) {
            add('task', applied.task.join(', '), 'fa-tag');
        }
        if (applied.type.length) {
            add('type', applied.type.join(', '), 'fa-microchip');
        }
        if (applied.info > 0) add('properties', `Info ≥ ${applied.info}%`, 'fa-circle-info');
        if (applied.eco > 0) add('properties', `Eco ≥ ${applied.eco}%`, 'fa-leaf');
        if (applied.parameters !== '') add('properties', `Parameters ≤ ${parameterLabel(applied.parameters)}`, 'fa-sliders');
        $extras.prop('hidden', !$extras.children().length);
    }
    function renderSidebar() {
        $baseOnly.prop('checked', applied.base_only);
        $localOnly.prop('checked', applied.local_only);
        updateCategoryChecks(); renderExtras(); updateView();
    }
    function renderOptions(key) {
        const $dashboard = $modal.find(`.filter-dashboard[data-filter="${key}"]`).empty();
        if (!optionReady[key] || optionErrors[key]) {
            $dashboard.append($('<p>', {class:'dashboard-description'}).text(optionErrors[key] ? 'Options could not be loaded.' : 'Loading options…'));
            if (optionErrors[key]) $dashboard.append($('<button>', {type:'button', 'data-retry':key, class:'filter-retry'}).text('Retry'));
            return;
        }
        const selected = new Set(draft[key]);
        optionGroups[key].forEach((group, index) => {
            const $group = $('<div>', {class:'filter-option-group'});
            if (group.name) {
                const all = group.values.every(v => selected.has(v));
                const some = group.values.some(v => selected.has(v));
                const $label = $('<label>', {class:'filter-optgroup'});
                $('<input>', {type:'checkbox', 'data-group':index, 'data-kind':key}).prop({checked:all, indeterminate:some && !all}).appendTo($label);
                $label.append($('<span>').text(group.name)).appendTo($group);
            }
            for (const value of group.values) {
                const $label = $('<label>', {class:'filter-option'});
                $('<input>', {type:'checkbox', 'data-kind':key, 'data-option':value}).prop('checked', selected.has(value)).appendTo($label);
                $label.append($('<span>').text(value)).appendTo($group);
            }
            $dashboard.append($group);
        });
    }
    function updateGroupChecks(key) {
        const $dashboard = $modal.find(`.filter-dashboard[data-filter="${key}"]`);
        $dashboard.find('[data-group]').each(function () {
            const values = optionGroups[key][Number(this.dataset.group)].values;
            const all = values.every(v => draft[key].includes(v));
            this.checked = all;
            this.indeterminate = !all && values.some(v => draft[key].includes(v));
        });
    }
    function updateSlider(key) {
        const value = Number($(`#filter-${key}`).val()) || 0;
        $(`#filter-${key}`).css('--range-fill', `${value}%`).attr('aria-valuetext', value ? `${value}% minimum` : 'Any');
        $(`#filter-${key}-value`).text(value ? `≥ ${value}%` : 'Any');
        draft[key] = value;
    }
    function restoreProperties() {
        for (const key of ['info','eco']) { $(`#filter-${key}`).val(draft[key]); updateSlider(key); }
        let unit = 1e9;
        if (draft.parameters !== '') unit = [1e12,1e9,1e6,1e3,1].find(n => Number(draft.parameters) >= n) || 1;
        $('#filter-parameter-unit').val(String(unit));
        $('#filter-parameters').val(draft.parameters === '' ? '' : Number(draft.parameters)/unit)[0].setCustomValidity('');
    }
    function switchTab(tab, focus = false) {
        if (!tabs.includes(tab)) return;
        currentTab = tab;
        $modal.find('[role="tab"]').each(function () {
            const active = this.dataset.tab === tab;
            this.setAttribute('aria-selected', String(active)); this.tabIndex = active ? 0 : -1;
            if (active && focus) this.focus();
        });
        $modal.find('[data-panel]').each(function () { this.hidden = this.dataset.panel !== tab; });
    }
    function openFilters(tab = 'task') {
        draft = copyState(applied);
        previousFocus = document.activeElement;
        for (const key of ['task','type']) renderOptions(key);
        restoreProperties();
        $modal.addClass('modal--active').attr('aria-hidden','false').find('.modal__content').addClass('modal__content--active');
        $more.attr('aria-expanded','true');
        switchTab(tab,true);
    }
    function closeFilters() {
        $modal.removeClass('modal--active').attr('aria-hidden','true').find('.modal__content').removeClass('modal__content--active');
        $more.attr('aria-expanded','false');
        if (previousFocus?.isConnected) previousFocus.focus();
        else $more.trigger('focus');
        previousFocus = null;
        draft = emptyState();
    }
    function applyFilters() {
        const field = $('#filter-parameters')[0];
        field.setCustomValidity('');
        const raw = field.value;
        if (!field.validity.valid) { switchTab('properties'); field.reportValidity(); return; }
        const total = Number(raw) * Number($('#filter-parameter-unit').val());
        if (raw !== '' && (!Number.isSafeInteger(total) || total < 0)) {
            field.setCustomValidity('Enter a non-negative whole number of parameters within the supported range.');
            switchTab('properties'); field.reportValidity(); return;
        }
        draft.parameters = raw === '' ? '' : total;
        const changed = JSON.stringify(draft) !== JSON.stringify(applied);
        applied = copyState(draft);
        const focused = document.activeElement;
        closeFilters();
        const restoreToMore = $extras[0].contains(document.activeElement);
        renderSidebar();
        if (restoreToMore || !document.activeElement?.isConnected || focused === document.activeElement) $more.trigger('focus');
        if (changed) refresh();
    }
    function escapeHtml(text) { return String(text).replace(/[&<>"']/g, ch => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[ch]); }
    function highlightName(name, query) {
        const text = String(name ?? '').replace(/\\(\[|\])/g, '$1');
        if (!query) return escapeHtml(text);
        const regex = new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g,'\\$&'), 'gi');
        let output = '', last = 0;
        for (const match of text.matchAll(regex)) {
            output += escapeHtml(text.slice(last, match.index)) + '<strong class="search-highlight">' + escapeHtml(match[0]) + '</strong>';
            last = match.index + match[0].length;
        }
        return output + escapeHtml(text.slice(last));
    }
    function renderCard(it, query) {
        const percent = Math.max(0, Math.min(100, Math.round(Number(it.quality)*100) || 0));
        const aiact = Math.max(0, Math.min(100, Math.round(Number(it.aiact)*100) || 0));
        const energy = Math.max(0, Math.min(200, parseFloat(it.energy) || 0));
        const scoreColor = v => v > 70 ? 'var(--green-primary)' : v > 40 ? 'var(--yellow-primary)' : '#F87F76';
        const type = String(it.type || it.task || '').toLowerCase();

        return Mustache.render(cardTemplate, {
            id:it.id, name:highlightName(it.name,query),
            percent, dashOffset:100-percent, qualityColor:scoreColor(percent),
            hasAIAct:aiact>60,
            aiact, aiactDashOffset:0, aiactColor:scoreColor(aiact),
            description:it.description || '',
            energy:Math.round(100-energy/2),
            hasEnergy:energy!==0,
            energyDashOffset:energy/2, energyColor:scoreColor(100-energy/2),
            isDraft:!it.desc, versionText:it.desc || '',
            creatorText:it.creator || '',
            hasType:!!type, type, task:String(it.task || '').toLowerCase(),
            aiactText: aiact>90?"Ready":aiact>60?"Partial":""
        });
    }
    function renderPagination(total, count) {
        const first = (currentPage - 1) * PAGE_SIZE + 1;
        $('#model-page-summary').text(total ?
            `${countFormat.format(first)}–${countFormat.format(first + count - 1)} of ${countFormat.format(total)} models` : '');
        $pageButtons.empty();
        $pagination.prop('hidden', total === 0);
        if (pageCount <= 1) return;

        function addButton(label, page, accessibleLabel, disabled = false, active = false) {
            const $button = $('<button>', {type: 'button', 'data-page': page, 'aria-label': accessibleLabel})
                .text(label).prop('disabled', disabled);
            if (active) $button.attr('aria-current', 'page');
            $pageButtons.append($button);
        }
        addButton('‹', currentPage - 1, 'Previous page', currentPage === 1);
        const numbers = [...new Set([1, pageCount, ...[currentPage - 1, currentPage, currentPage + 1]
            .filter(page => page >= 1 && page <= pageCount)])].sort((a, b) => a - b);
        let previous = 0;
        for (const page of numbers) {
            if (page - previous > 1) $pageButtons.append($('<span>', {class: 'page-ellipsis', 'aria-hidden': 'true'}).text('…'));
            addButton(countFormat.format(page), page, `Page ${page}`, false, page === currentPage);
            previous = page;
        }
        addButton('›', currentPage + 1, 'Next page', currentPage === pageCount);
    }

    // Abort/ignore stale responses when the search or filters change.
    function refresh(delay = 0, page = 1, fromNavigation = false) {
        currentPage = page;
        pageCount = 0;
        // Preserve the last rendered page and summary during debounce and network waits.
        $pageButtons.find('button').prop('disabled', true);
        $('.repository-results').attr('aria-busy', 'true');
        clearTimeout(timer);
        const serial = ++requestId;
        if (request) { request.abort(); request = null; }
        updateView();
        $error.prop('hidden',true).empty();
        // Show the overlay only for the initial load, not over existing cards.
        $('#loading').toggle(!$tbody.children().length);
        timer = setTimeout(() => {
            const data = payload();
            request = $.ajax({url:'/transparency/cards', method:'POST', contentType:'application/json', dataType:'json', data:JSON.stringify(data),
                success: async response => {
                    if (serial !== requestId) return;
                    const results = response?.results;
                    const total = response?.total;
                    const pages = response?.pages;
                    if (!Array.isArray(results) || !Number.isSafeInteger(total) || total < 0 ||
                        !Number.isSafeInteger(pages) || pages !== Math.ceil(total / PAGE_SIZE) ||
                        results.length !== Math.max(0, Math.min(PAGE_SIZE, total - (data.page - 1) * PAGE_SIZE))) {
                        showError('Could not load a valid page of models. Please try again.');
                        return;
                    }
                    // The dataset may have shrunk since the previous request.
                    if (pages && data.page > pages) { refresh(0, pages, fromNavigation); return; }
                    if (!pages) currentPage = 1;
                    try { await templateReady; } catch { if(serial===requestId) showError('Could not load the model card template.'); return; }
                    if (serial !== requestId) return;
                    const fragment = results.map(it => renderCard(it,data.query)).join('');
                    if (fragment) $tbody.html(fragment);
                    else $tbody.empty().append($('<tr class="no-model-results">').append($('<td>').text('No matching results')));
                    $('#resultsTable').prop('hidden',false).show();
                    $('#loading').hide();
                    $('.repository-results').attr('aria-busy', 'false');
                    pageCount = pages;
                    renderPagination(total, results.length);
                    if (fromNavigation) {
                        // Bring the new page into view rather than leave the reader at the footer.
                        document.getElementById('resultsTable').focus({preventScroll: true});
                        window.scrollTo({top: 0, behavior: 'instant'});
                    }
                }, error:(_xhr,status) => { if(serial===requestId && status!=='abort') showError('Could not load models. Please try again.'); }
            });
        },delay);
    }
    function showError(message) {
        $pagination.prop('hidden', true);
        $('#loading').hide();
        $('.repository-results').attr('aria-busy', 'false');
        $error.text(message + ($tbody.children().length ? ' Perhaps you are offline.' : '')).prop('hidden', false);
    }
    const templateReady = Promise.resolve($.get('templates/index/cardRow.mustache')).then(template => {cardTemplate=template;});
    templateReady.catch(() => {}); // Report template failures in refresh().

    $pageButtons.on('click', 'button[data-page]', function () {
        const page = Number(this.dataset.page);
        if (!this.disabled && Number.isSafeInteger(page) && page >= 1 && page <= pageCount && page !== currentPage) {
            refresh(0, page, true);
        }
    });
    function clearFilters() {
        applied = emptyState();
        renderSidebar(); refresh();
    }
    $allModels.on('click', clearFilters);
    $grid.on('click', '[data-category]', function () {
        const group = optionGroups.task[Number(this.dataset.category)];
        if (!group || hasCustomFilters()) return;
        // Domain selection is exclusive. Boolean switches remain independent.
        if (applied.task.length === group.values.length && group.values.every(value => applied.task.includes(value))) return;
        applied.task = group.values.slice();
        renderSidebar(); refresh();
    });
    $baseOnly.on('change', function () { applied.base_only = this.checked; renderSidebar(); refresh(); });
    $localOnly.on('change', function () { applied.local_only = this.checked; renderSidebar(); refresh(); });
    $topic.on('input', () => refresh(150));
    $more.on('click', () => openFilters());
    $extras.on('click', '[data-edit-tab]', function () { openFilters(this.dataset.editTab); });
    $modal.on('click','[data-tab]',function(){switchTab(this.dataset.tab,true);});
    $modal.on('keydown','[role="tab"]',function(e){const i=tabs.indexOf(currentTab); const next={ArrowLeft:tabs[(i+2)%3],ArrowRight:tabs[(i+1)%3],Home:tabs[0],End:tabs[2]}[e.key]; if(next){e.preventDefault();switchTab(next,true);}});
    $modal.on('change','[data-option], [data-group]',function(){
        const key=this.dataset.kind; const set=new Set(draft[key]);
        const values=this.hasAttribute('data-group') ? optionGroups[key][Number(this.dataset.group)].values : [this.dataset.option];
        for(const value of values) this.checked ? set.add(value) : set.delete(value);
        draft[key]=[...set];
        const selected=new Set(draft[key]);
        $modal.find(`.filter-dashboard[data-filter="${key}"] [data-option]`).each(function(){this.checked=selected.has(this.dataset.option);});
        updateGroupChecks(key);
    });
    $modal.on('click','[data-retry]',function(){optionReady[this.dataset.retry]=false;optionErrors[this.dataset.retry]=false;renderOptions(this.dataset.retry);loadOptions(this.dataset.retry);});
    $modal.on('input','#filter-info, #filter-eco',function(){updateSlider(this.id.slice(7));});
    $modal.on('input change','#filter-parameters, #filter-parameter-unit',()=>$('#filter-parameters')[0].setCustomValidity(''));
    $modal.on('click','.filter-done',applyFilters);
    $modal.on('click','.filter-cancel',closeFilters);
    $modal.on('click','#filter-clear',()=>{draft={...emptyState(),base_only:applied.base_only,local_only:applied.local_only};for(const key of ['task','type'])renderOptions(key);restoreProperties();});
    $modal.on('click',function(e){if(e.target===this)closeFilters();});
    // Capture Escape before any shared modal handler can alter the dialog.
    document.addEventListener('keydown',e=>{
        if(!$modal.hasClass('modal--active'))return;
        if(e.key==='Escape'){e.preventDefault();e.stopImmediatePropagation();closeFilters();return;}
        if(e.key==='Tab'){
            const focusable=$modal.find('button,input,select,[tabindex]').filter(':visible:not(:disabled)').filter(function(){return this.tabIndex>=0;}).get();
            if(!focusable.length)return;
            const first=focusable[0],last=focusable[focusable.length-1];
            if(e.shiftKey && document.activeElement===first){e.preventDefault();last.focus();}
            else if(!e.shiftKey && document.activeElement===last){e.preventDefault();first.focus();}
        }
    },true);
    renderCategories(); renderSidebar(); refresh();
    for (const key of ['task','type']) loadOptions(key);
});
