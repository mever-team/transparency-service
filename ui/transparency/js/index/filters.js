/* Transparent AI — repository browsing and filters.
 * Existing backend: POST /transparency/cards, grouped GET option lists.
 * Property filters use raw parameter counts and the energy scale. */
$(function () {
    'use strict';
    const $topic = $('#topic');
    const $tbody = $('#resultsTable tbody');
    const $chips = $('.header .filters .columns');
    const $modal = $('#filters');
    const $grid = $('#model-category-grid');
    const $intro = $('#model-browse-intro');
    const $error = $('#search-error');
    const $pagination = $('#model-pagination');
    const $pageButtons = $('#model-page-buttons');
    const PAGE_SIZE = 8;
    let currentPage = 1, pageCount = 0;
    const tabs = ['task', 'type', 'properties'];
    const optionGroups = {task: [], type: []};
    const optionErrors = {task: false, type: false};
    const optionReady = {task: false, type: false};
    const emptyState = () => ({task: [], type: [], info: 0, eco: 0, parameters: '', base_only: false});
    let applied = emptyState();
    let draft = emptyState();
    let showAll = false;
    let databaseTotal = null;
    let currentTab = 'task';
    let previousFocus = null;
    let timer, request = null, requestId = 0;
    let cardTemplate = null;
    const countFormat = new Intl.NumberFormat();

    const $baseOnly = $('<input>', {type:'checkbox', id:'filter-base-only'});
    $modal.find('[data-panel="properties"]').append(
        $('<label>', {class:'filter-option'}).append($baseOnly, $('<span>').text('Only base models'))
    );

    // Eco score = 100 - energy / 2, so a minimum eco score becomes a maximum energy.
    // Existing task/type arrays and info (percent string) remain unchanged.
    function propertyPayload(state) {
        const properties = {};
        if (state.info > 0) properties.info = String(state.info);
        if (state.eco > 0) properties.energy = (100 - Number(state.eco)) * 2; // maximum energy, 0–200
        if (state.parameters !== '') properties.parameters = Number(state.parameters); // maximum raw count
        if (state.base_only) properties.base_only = true;
        return properties;
    }
    function payload() {
        const data = {query: String($topic.val() || '').trim(), page: currentPage, page_size: PAGE_SIZE};
        for (const key of ['task', 'type']) if (applied[key].length) data[key] = applied[key].slice();
        return Object.assign(data, propertyPayload(applied));
    }
    function hasFilters() {
        return applied.task.length || applied.type.length || applied.info > 0 || applied.eco > 0 || applied.parameters !== '' || applied.base_only;
    }
    function isLanding() { return !showAll && !String($topic.val() || '').trim() && !hasFilters(); }
    function copyState(state) { return {...state, task: state.task.slice(), type: state.type.slice()}; }
    function icon(name) { return $('<i>', {class: 'fa-solid ' + name, 'aria-hidden': 'true'}); }
    function updateView() {
        const landing = isLanding();
        document.body.dataset.indexView = landing ? 'landing' : 'results';
        $('#model-browse').prop('hidden', !landing);
        $('#resultsTable').prop('hidden', landing);
        if (landing) { $tbody.empty(); $pagination.prop('hidden', true); }
        const count = databaseTotal;
        $intro.text((count === null ? '' : `Hello! There ${count === 1 ? 'is' : 'are'} ${countFormat.format(count)} ${count === 1 ? 'model' : 'models'} in our database. `) + 'Looking for a specific domain?');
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
    function renderCategories() {
        $grid.find('[data-category]').remove();
        optionGroups.task.forEach((group, i) => {
            if (!group.name) return;
            const glyph = categoryIcons[group.name.toLowerCase()] || 'fa-layer-group';
            $('<button>', {type:'button', class:'model-category', 'data-category':i})
                .append(icon(glyph), $('<span>').text(group.name), icon('fa-chevron-right').addClass('category-arrow')).appendTo($grid);
        });
        $('#category-status').text(optionErrors.task ? 'Task categories could not be loaded. You can still search or show all models.' : !optionReady.task ? 'Loading task categories…' : '');
    }
    function loadOptions(key) {
        return $.getJSON('/transparency/options/overview/' + key).then(data => {
            optionGroups[key] = parseGroups(data);
            optionReady[key] = true;
            optionErrors[key] = false;
        }).catch(() => { optionErrors[key] = true; optionReady[key] = true; }).then(() => {
            if (key === 'task') renderCategories();
            if ($modal.hasClass('modal--active')) renderOptions(key);
        });
    }
    function describeList(key, values) {
        const complete = optionGroups[key].find(g => g.name && g.values.length === values.length && g.values.every(v => values.includes(v)));
        if (complete) return complete.name;
        return values.length > 3 ? `${values.length} selected` : values.join(', ');
    }
    function parameterLabel(value) {
        for (const [unit, scale] of [['T',1e12], ['B',1e9], ['M',1e6], ['K',1e3]]) if (Number(value) >= scale) return `${Number((Number(value)/scale).toPrecision(6))}${unit}`;
        return countFormat.format(Number(value));
    }
    function renderChips() {
        $chips.empty();
        const add = (key, label, value, tab) => {
            const $chip = $('<div>', {class:'filter active-filter', 'data-filter':key});
            $('<button>', {type:'button', class:'filter-chip-edit', 'data-edit-tab':tab, title:value || label}).append(icon('fa-pencil'), $('<span>').text(value ? `${label}: ${value}` : label)).appendTo($chip);
            $('<button>', {type:'button', class:'remove-filter', 'data-remove':key, 'aria-label':`Remove ${label} filter`}).append(icon('fa-xmark')).appendTo($chip);
            $chips.append($chip);
        };
        for (const key of ['task','type']) if (applied[key].length) add(key, key === 'task' ? 'Task' : 'Type', describeList(key, applied[key]), key);
        if (applied.info > 0) add('info','Info',`≥ ${applied.info}%`,'properties');
        if (applied.eco > 0) add('eco','Eco',`≥ ${applied.eco}%`,'properties');
        if (applied.parameters !== '') add('parameters','Parameters',`≤ ${parameterLabel(applied.parameters)}`,'properties');
        if (applied.base_only) add('base_only','Only base models','','properties');
        $('.header .filters').toggleClass('filters-empty', !$chips.children().length);
        $('#search-filter-btn').prop('disabled', false);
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
        $baseOnly.prop('checked', draft.base_only);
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
        $('#search-filter-btn').attr('aria-expanded','true');
        switchTab(tab,true);
    }
    function closeFilters() {
        $modal.removeClass('modal--active').attr('aria-hidden','true').find('.modal__content').removeClass('modal__content--active');
        $('#search-filter-btn').attr('aria-expanded','false');
        if (previousFocus?.isConnected) previousFocus.focus();
        else $('#search-filter-btn').trigger('focus');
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
        draft.base_only = $baseOnly.prop('checked');
        const changed = JSON.stringify(draft) !== JSON.stringify(applied);
        const wasBaseOnly = applied.base_only;
        applied = copyState(draft);
        if (changed) showAll = wasBaseOnly && !applied.base_only && !hasFilters();
        closeFilters(); renderChips(); refresh();
    }
    function escapeHtml(text) { return String(text).replace(/[&<>"']/g, ch => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[ch]); }
    function highlightName(name, query) {
        const text = String(name ?? '');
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
        const energy = Math.max(0, Math.min(200, parseFloat(it.energy) || 0));
        const scoreColor = v => v > 70 ? 'var(--green-primary)' : v > 40 ? 'var(--yellow-primary)' : '#F87F76';
        const type = String(it.type || it.task || '').toLowerCase();
        return Mustache.render(cardTemplate, {
            id:it.id, name:highlightName(it.name,query), percent, dashOffset:100-percent, qualityColor:scoreColor(percent),
            description:it.description || '', energy, hasEnergy:energy!==0, energyDashOffset:energy/2, energyColor:scoreColor(100-energy/2),
            isDraft:!it.desc, versionText:it.desc || '', creatorText:it.creator || '', hasType:!!type, type, task:String(it.task || '').toLowerCase()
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

    // Do not render cards for the landing view, even though the count endpoint
    // currently returns a results array as well. Abort/ignore stale responses.
    function refresh(delay = 0, page = 1, fromNavigation = false) {
        currentPage = page;
        pageCount = 0;
        $pagination.prop('hidden', true);
        clearTimeout(timer);
        const serial = ++requestId;
        if (request) { request.abort(); request = null; }
        updateView();
        $error.prop('hidden',true).empty();
        $tbody.empty();
        $('#resultsTable').hide();
        $('#loading').toggle(!isLanding());
        timer = setTimeout(() => {
            const data = payload(), landing = isLanding();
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
                    if (!data.query && !hasFilters()) databaseTotal = total;
                    if (landing) { updateView(); $('#loading').hide(); return; }
                    // The dataset may have shrunk since the previous request.
                    if (pages && data.page > pages) { refresh(0, pages, fromNavigation); return; }
                    if (!pages) currentPage = 1;
                    try { await templateReady; } catch { if(serial===requestId) showError('Could not load the model card template.'); return; }
                    if (serial !== requestId) return;
                    const fragment = results.map(it => renderCard(it,data.query)).join('');
                    if (fragment) $tbody.html(fragment);
                    else $tbody.append($('<tr class="no-model-results">').append($('<td>').text('No matching results')));
                    $('#resultsTable').prop('hidden',false).show();
                    $('#loading').hide();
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
    function showError(message) { $pagination.prop('hidden', true); $('#loading').hide(); $error.text(message).prop('hidden',false); }
    const templateReady = Promise.resolve($.get('templates/index/cardRow.mustache')).then(template => {cardTemplate=template;});
    templateReady.catch(() => {}); // landing mode does not require the card template

    $pageButtons.on('click', 'button[data-page]', function () {
        const page = Number(this.dataset.page);
        if (!this.disabled && Number.isSafeInteger(page) && page >= 1 && page <= pageCount && page !== currentPage) {
            refresh(0, page, true);
        }
    });
    $('#search-filter-btn').on('click', () => openFilters());
    $chips.on('click','[data-edit-tab]',function(){openFilters(this.dataset.editTab);});
    $chips.on('click','[data-remove]',function(){const key=this.dataset.remove; applied[key]=emptyState()[key]; showAll=key==='base_only' && !hasFilters(); renderChips(); refresh();});
    $grid.on('click','[data-show-all]',()=>{applied=emptyState(); applied.base_only=true; $topic.val(''); showAll=true; renderChips(); refresh();});
    $grid.on('click','[data-category]',function(){const group=optionGroups.task[Number(this.dataset.category)]; if(!group)return; applied=emptyState(); applied.task=group.values.slice(); $topic.val(''); showAll=false; renderChips(); refresh();});
    $topic.on('input',()=>{showAll=false; refresh(150);});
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
    $modal.on('click','[data-retry]',function(){optionReady[this.dataset.retry]=false;renderOptions(this.dataset.retry);loadOptions(this.dataset.retry);});
    $modal.on('input','#filter-info, #filter-eco',function(){updateSlider(this.id.slice(7));});
    $modal.on('change','#filter-base-only',function(){draft.base_only=this.checked;});
    $modal.on('input change','#filter-parameters, #filter-parameter-unit',()=>$('#filter-parameters')[0].setCustomValidity(''));
    $modal.on('click','.filter-done',applyFilters);
    $modal.on('click','.filter-cancel',closeFilters);
    $modal.on('click','#filter-clear',()=>{draft=emptyState();for(const key of ['task','type'])renderOptions(key);restoreProperties();});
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
    renderChips(); renderCategories(); refresh();
    for (const key of ['task','type']) loadOptions(key);
});
