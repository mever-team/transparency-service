import {htmlToMarkdown, markdownToHtml, initMediumEditor, initTableControls} from "./medium_editor.js"


export function formatHours(hours) {
    const totalSeconds = Math.round(hours * 3600);

    const h = Math.floor(totalSeconds / 3600);
    const m = Math.floor((totalSeconds % 3600) / 60);
    const s = totalSeconds % 60;

    const parts = [];

    if (h > 0) parts.push(`${h} hour${h !== 1 ? "s" : ""}`);
    if (m > 0) parts.push(`${m} minute${m !== 1 ? "s" : ""}`);
    if (s > 0) parts.push(`${s} second${s !== 1 ? "s" : ""}`);

    return parts.length > 0 ? parts.join(" and ") : "0 seconds";
}

export function formatKWh(kWh) {
    const wh = kWh * 1000;
    const units = [
        { name: 'TWh', factor: 1e12 },
        { name: 'GWh', factor: 1e9 },
        { name: 'MWh', factor: 1e6 },
        { name: 'kWh', factor: 1e3 },
        { name: 'Wh',  factor: 1 },
        { name: 'mWh', factor: 1e-3 },
        { name: 'μWh', factor: 1e-6 },
        { name: 'nWh', factor: 1e-9 },
        { name: 'pWh', factor: 1e-12 }
    ];

    let bestUnit = units[units.length - 1]; // fallback to smallest
    let bestValue = wh / bestUnit.factor;

    for (const unit of units) {
        const value = wh / unit.factor;
        if (value >= 1 && value < 1000) {
        bestUnit = unit;
        bestValue = value;
        break;
        }
    }

    const formattedNumber = (Math.abs(bestValue - Math.round(bestValue)) < 1e-10)
        ? Math.round(bestValue).toString()
        : bestValue.toFixed(2).replace(/\.?0+$/, '');

    return `${formattedNumber} ${bestUnit.name}`;
}

export function formatKg(kg) {
    const grams = kg * 1000;
    const units = [
        { name: 'Mt',   factor: 1e12 },
        { name: 'kt',   factor: 1e9 },
        { name: 't',    factor: 1e6 },
        { name: 'kg',   factor: 1e3 },
        { name: 'g',    factor: 1 },
        { name: 'mg',   factor: 1e-3 },
        { name: 'μg',   factor: 1e-6 },
        { name: 'ng',   factor: 1e-9 }
    ];

    let bestUnit = units[units.length - 1];
    let bestValue = grams / bestUnit.factor;

    for (const unit of units) {
        const value = grams / unit.factor;
        if (value >= 1 && value < 1000) {
        bestUnit = unit;
        bestValue = value;
        break;
        }
}

const formatted = (Math.abs(bestValue - Math.round(bestValue)) < 1e-10)
    ? Math.round(bestValue).toString()
    : bestValue.toFixed(2).replace(/\.?0+$/, '');
return `${formatted} ${bestUnit.name}`;
}

$(function() {
    // Show the existing icon tooltip when hovering anywhere over the field label.
    // Keep its original anchor and appearance; only extend the hover target.
    $('<style>', {id: 'trai-field-label-tooltip-style'})
        .text('.field-info:hover > .info-tooltip[data-tooltip]::after { opacity: 1; }')
        .appendTo(document.head);

    // Keep existing click handlers as the single source of navigation behavior.
    $(document).on('keydown', '.card_view [role="button"], .menu [role="button"], #import_selector [role="button"]', function (e) {
        if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            $(this).trigger('click');
        }
    });
    let cardJson;
    let summaryJson;
    const fieldStates = new Set();
    let saving = false;
    let refining = false;
    let importing = false;
    let refinementStatusPending = false;
    let renderGeneration = 0;
    let pendingAction = null;
    let replayingAction = false;
    let comparedJson;
    let comparedJsonSimple;
    let historyLoading = false;
    const hasNumberOfParams = [
        "Neural Networks",
        "Convolutional Neural Network",
        "Recurrent Neural Network",
        "Multilayer Perceptron",
        "Transformer",
        "Graph Neural Network",
        "Autoencoder",
        "Generative Adversarial Network"
    ]

    function renderQuality(jsonData) {
        const percent = Math.round(Number(jsonData.quality) * 100);
        $("#details-info").text(jsonData.quality != null && Number.isFinite(percent) ? `(${Math.max(0, Math.min(100, percent))}% info)` : "");
        const qualityColor =
            percent > 70 ? 'var(--green-primary)' :
            percent > 40  ? 'var(--yellow-primary)' :
            '#F87F76';
        const dashOffset = 100 - percent;
        $("#model-quality").html(`
             <div style="position:relative;display:flex;align-items:center;justify-content:center;">
                <svg class="quality-circle" viewBox="0 0 36 36">
                <circle cx="18" cy="18" r="18"
                        fill="none" stroke="var(--bg-tertiary)" stroke-width="3"/>

                <circle cx="18" cy="18" r="18"
                        fill="none"
                        stroke="${qualityColor}"
                        stroke-width="3"
                        stroke-dasharray="100"
                        pathLength="100"
                        stroke-dashoffset="${dashOffset}"/>
                <text x="18" y="-5" class="quality-text">info</text>
                </svg>
                <i class="fa-solid fa-list-check"
                   style="position:absolute;
                          top:50%;
                          left:50%;
                          transform:translate(-50%,-50%);
                          font-size:16px;
                          color:${qualityColor};">
                </i>
            </div>
        `);
        const energy= Math.max(0, Math.min(200, parseFloat(jsonData.energy) || 0));
        if(energy) {
            const energyColor =
                100-energy/2 > 70 ? 'var(--green-primary)' :
                100-energy/2 > 40 ? 'var(--yellow-primary)' :
                '#F87F76';
            const energyDashOffset = (energy / 2);
            $("#model-eco").html(`
                <div style="position:relative;display:flex;align-items:center;justify-content:center;">
                    <svg class="quality-circle" viewBox="0 0 36 36">
                    <circle cx="18" cy="18" r="18" fill="none" stroke="var(--bg-tertiary)" stroke-width="3"/>
                    <circle cx="18" cy="18" r="18"
                            fill="none"
                            stroke="${energyColor}"
                            stroke-width="3"
                            stroke-dasharray="100"
                            pathLength="100"
                            stroke-dashoffset="${energyDashOffset}"/>
                    <text x="18" y="-5" class="quality-text">eco</text>
                    </svg>
                    <i class="fa-solid fa-leaf"
                       style="position:absolute;
                              top:50%;
                              left:50%;
                              transform:translate(-50%,-50%);
                              font-size:16px;
                              color:${energyColor};">
                    </i>
                    </div>
            `);
        }
        else $("#model-eco").html("");
    }


    // Font Awesome Free 6.5 field icons, keyed by ModelCard schema names.
    const FIELD_ICONS = Object.freeze({
        // Model identity and overview
        title: "fa-heading",
        name: "fa-tag",
        description: "fa-align-left",
        creator: "fa-user",
        date: "fa-calendar-days",
        version: "fa-code-branch",
        type: "fa-diagram-project",
        parameters: "fa-sliders",
        task: "fa-bullseye",
        license: "fa-file-contract",
        home: "fa-house",
        contact: "fa-envelope",
        citation: "fa-quote-left",
        more: "fa-ellipsis",
        // Intended use
        use_cases: "fa-list-check",
        oversight: "fa-eye",
        user_groups: "fa-users",
        out_of_scope_use: "fa-ban",
        software: "fa-code",
        instructions: "fa-book-open",
        inputs_outputs: "fa-right-left",
        factors: "fa-filter",
        hardware: "fa-microchip",
        // Training and evaluation
        datasets: "fa-database",
        motivation: "fa-lightbulb",
        preprocessing: "fa-gears",
        standards: "fa-clipboard-check",
        update: "fa-rotate",
        // Performance
        analysis: "fa-chart-line",
        metrics: "fa-chart-simple",
        thresholds: "fa-gauge-high",
        methodology: "fa-list-ol",
        energy_consumption: "fa-bolt",
        environmental_impact: "fa-leaf",
        bias: "fa-scale-unbalanced",
        // Safety
        ethics: "fa-handshake",
        fairness: "fa-scale-balanced",
        risks: "fa-triangle-exclamation",
        security: "fa-shield-halved",
        caveats: "fa-circle-exclamation",
    });

    function getFieldIcon(fieldName) {
        const key = String(fieldName ?? "").trim().toLowerCase().replace(/\s+/g, "_");
        if (!Object.prototype.hasOwnProperty.call(FIELD_ICONS, key)) return "!!";
        return `<i class="fa-solid ${FIELD_ICONS[key]}" aria-hidden="true"></i>`;
    }

    function formatFieldName(name) {
        const text = name.replace(/_/g, " ");
        return text.charAt(0).toUpperCase() + text.slice(1);
    }

    function error_message(message) {
        console.log(message);
        $('#popup-error-screen').css('display' , 'flex');
        if(message) $('#error-message').html(message);
    }

    function error_handler(xhr, status, error) {
        try {
            const resp = JSON.parse(xhr.responseText);
            error_message(resp.error || error);
        }
        catch(e) { error_message(""); }
    }

    // Close confirmation modal
    $('#cancel-delete-btn').on('click', function () {$('#delete-confirm-screen').css('display' , 'none')});
    $('#cancel-report-btn').on('click', function () {$('#report-confirm-screen').css('display' , 'none')});
    $('#cancel-autocomplete-btn').on('click', function () {$('#modal-autocomplete-screen').css('display' , 'none')});
    $('#cancel-refine-btn').on('click', function () {$('#modal-refine-screen').css('display' , 'none')});

    $(document).on("click", ".naccs .menu div", function () {
        let numberIndex = $(this).index();
        if (!$(this).hasClass("active")) {
            $(".naccs .menu div").removeClass("active");
            $(".nacc > li").removeClass("active");
            $(".nacc > li").not("#simpleSection").eq(numberIndex).addClass("active");
            $(this).addClass("active");
        }
        $(window).trigger('resize');
    });


    $(document).on('keydown', (e) => {
    if (e.key === 'Escape') {
        const modals = [
            'delete-confirm-screen',
            'report-confirm-screen', // TODO: iterate through all these modals vias their common class selector instead
            'modal-autocomplete-screen',
            'modal-refine-screen',
            'popup-error-screen',
            'delete-success-screen',
            'card-locked',
            'modal-autocomplete-screen',
        ];
        modals.forEach(id => {
            const $el = $(`#${id}`);
            if ($el.length && $el.is(':visible')) $el.hide();
        });
    }
    });

    const urlParams = new URLSearchParams(window.location.search);
    const id = urlParams.get('id');
    const compareto = urlParams.get('compareto');
    const $menu = $('.menu');
    // $menu.css({visibility: 'hidden', display: 'block'});
    // let menuOffsetTop = $menu.offset().top; // this will be updated, depending on history taking up space
    // $menu.css({visibility: '',display: 'none'});
    const pageUrl = encodeURIComponent(window.location.href);
    const pageTitle = encodeURIComponent(document.title);
    $('#pdf_desc').hide();
    $('#metrics_desc').hide();
    $("#share-banner").attr("href", `/transparency/banner/${id}`);
    $("#share-x").attr("href", `https://twitter.com/intent/tweet?url=${pageUrl}&text=${pageTitle}`);
    $("#share-facebook").attr("href", `https://www.facebook.com/sharer/sharer.php?u=${pageUrl}`);
    $("#share-linkedin").attr("href", `https://www.linkedin.com/shareArticle?mini=true&url=${pageUrl}&title=${pageTitle}`);
    $("#share-whatsapp").attr("href", `https://wa.me/?text=${pageUrl}`);
    $("#share-telegram").attr("href", `https://t.me/share/url?url=${pageUrl}&text=${pageTitle}`);
    $('#account-btn').click(() => { window.location.href = 'account.html'; });

    // Use the URL tab for both external sources and cards hosted on this service.
    // Never infer a local card from a matching filename on a different origin.
    function detectServiceCard(value) {
        const raw = String(value ?? '').trim();
        if (!raw) return null;
        let url;
        try { url = new URL(raw, window.location.href); } catch { return null; }
        const paths = new Set([new URL('model_card.html', window.location.href).pathname,
            new URL('card.html', window.location.href).pathname]);
        if (!/^https?:$/.test(url.protocol) || url.origin !== window.location.origin ||
            url.username || url.password || !paths.has(url.pathname)) return null;
        const ids = url.searchParams.getAll('id');
        const sourceId = ids.length === 1 && /^[1-9]\d*$/.test(ids[0]) ? ids[0] : null;
        return {sourceId, valid: !!sourceId && sourceId !== String(id)};
    }

    let importMode = 'url';
    const $importDialog = $('#modal-autocomplete-screen');
    function syncImportSource() {
        const local = importMode === 'url' ? detectServiceCard($('#card-url').val()) : null;
        const $hint = $('#import-source-hint');
        $hint.prop('hidden', !local).text(!local ? '' : !local.sourceId
            ? 'This card URL does not contain a valid model ID.'
            : !local.valid ? 'Choose a different model card.'
            : 'Transparent AI card detected. Missing information will be copied directly, without AI refinement.');
        $hint.toggleClass('is-error', !!local && !local.valid);
        $('#import-local-card').prop('hidden', !local).prop('disabled', importing || !local?.valid);
        $importDialog.find('.assistants_wrapper').toggle(!local);
        $importDialog.find('.assistants_wrapper .card-button').attr('data-type', importMode);
    }
    function selectImportMode(mode) {
        importMode = mode;
        const modes = {url: '#card-url,#card-url-p,#url_desc', pdf: '#pdf-container,#pdf_desc', metrics: '#metrics-container,#metrics_desc'};
        for (const [name, selectors] of Object.entries(modes)) {
            $('#' + name + '_text').toggleClass('active', name === mode);
            $(selectors).stop(true, true)[name === mode ? 'slideDown' : 'slideUp'](0);
        }
        $('#import-error').hide().empty();
        syncImportSource();
    }
    $('#url_text').on('click', () => selectImportMode('url'));
    $('#pdf_text').on('click', () => selectImportMode('pdf'));
    $('#metrics_text').on('click', () => selectImportMode('metrics'));
    $('#card-url').on('input change', () => { $('#import-error').hide().empty(); syncImportSource(); });
    selectImportMode('url');

    // Operation provenance is card- and user-scoped within this browser tab.
    // Explicit operation metadata from the server takes precedence for job flashes.
    const operationMemory = new Map();
    function operationKey(cardId) { return `trai:operation:${String(typeof loggedUser === 'undefined' ? '' : loggedUser)}:${cardId}`; }
    function readOperation(cardId = id) {
        const key = operationKey(cardId);
        try { return JSON.parse(sessionStorage.getItem(key)) || operationMemory.get(key) || null; }
        catch { return operationMemory.get(key) || null; }
    }
    function recordOperation(kind, completed = false, cardId = id, count = null) {
        const record = {kind, completed, count};
        const key = operationKey(cardId);
        operationMemory.set(key, record);
        try { sessionStorage.setItem(key, JSON.stringify(record)); } catch {}
        return record;
    }
    function operationKind(operation) {
        const name = String(operation ?? '').trim().toLowerCase();
        if (['refine', 'refinement'].includes(name)) return 'refine';
        if (['import', 'complete', 'completion', 'autocomplete'].includes(name)) return 'import';
        return null;
    }
    function mergeMissingFields(targetData, sourceData) {
        const payload = JSON.parse(JSON.stringify(targetData.filter(section => section.name !== 'history')));
        let count = 0;
        for (const section of payload) {
            const source = sourceData.find(item => item.name === section.name);
            if (!Array.isArray(section.value) || !Array.isArray(source?.value)) continue;
            for (const field of section.value) {
                // Publication is an explicit action; do not copy another card's version.
                if (field.name === 'version' || !isMissingFieldValue(field.value)) continue;
                const match = source.value.find(item => item.name === field.name);
                if (!match || typeof match.value !== 'string' || isMissingFieldValue(match.value)) continue;
                if (field.type && match.type && field.type !== match.type) continue;
                field.value = match.value;
                count++;
            }
        }
        return {payload, count};
    }
    async function importServiceCard() {
        if (importMode !== 'url' || importing || saving || refining || hasUnsaved() || !ownsCard()) return;
        const local = detectServiceCard($('#card-url').val());
        if (!local?.valid) return;
        importing = true;
        syncImportSource();
        $('#import-error').hide().empty();
        $('#agent-info').text('Importing information from a Transparent AI card…').addClass('active');
        syncDraftPanel();
        try {
            const headers = {Authorization: 'Bearer ' + token};
            const source = await $.ajax({url: '/transparency/card/' + encodeURIComponent(local.sourceId), method: 'GET', dataType: 'json', headers});
            if (!Array.isArray(source?.data)) throw new Error('The source card could not be read.');
            // Fetch the latest saved destination to avoid overwriting a stale snapshot.
            const target = await $.ajax({url: '/transparency/card/' + encodeURIComponent(id), method: 'GET', dataType: 'json', headers});
            if (target?.creator !== loggedUser || !Array.isArray(target.data)) throw new Error('The destination card could not be edited.');
            const {payload, count} = mergeMissingFields(target.data, source.data);
            if (!count) {
                $('#import-error').text('There are no missing fields that can be copied from this card.').show();
                return;
            }
            await $.ajax({url: '/transparency/card/' + encodeURIComponent(id), method: 'PUT', contentType: 'application/json', headers, data: JSON.stringify(payload)});
            recordOperation('card-import', true, id, count);
            $('#modal-autocomplete-screen').hide();
            showOperationFlash('card-import', null, count);
            await normalRender(null, false);
        } catch (error) {
            $('#import-error').text(error?.responseJSON?.error || error?.message || 'Could not import the source card.').show();
        } finally {
            importing = false;
            $('#agent-info').empty().removeClass('active');
            syncImportSource();
            syncDraftPanel();
        }
    }
    $('#import-local-card').on('click', importServiceCard);

    function hideHistory() {
        $('#history-dropdown').hide();
        $('.contents').show();
        $('#history-view').removeClass('active');
    }
    function showHistory() {
        $('#technical-view, #simple-view').removeClass('active');
        $('#history-view').addClass('active');
        $('#summary-heading').prop('hidden', true);
        $menu.removeClass('active');
        $('.contents').hide();
        $('#history-dropdown').show();

        if (historyLoading) return;
        historyLoading = true;
        const $c = $("#history-dropdown");
        $c.html('<div class="fieldLoader"></div>');
        $.ajax({
            url: "/transparency/card/history/" + id,
            method: "GET",
            dataType: "json",
            headers: token ? {"Authorization": "Bearer " + token} : {},
            success: function (history) {
                $c.html("");
                renderHistoryGraph(history.history, Number(id), $c[0]);
                historyLoading = false;
            },
            error: error_handler,
            complete: () => { historyLoading = false; }
        });
    }

    $('#simple-view').click(function(){
        if (!allowViewChange(this)) return;
        $('#technical-view').removeClass('active');
        hideHistory();
        $('#simple-view').addClass('active');
        $('#summary-heading').prop('hidden', false);
        $menu.removeClass('active');
        $('.contents').addClass('simple');
        $('.nacc > li').removeClass('active');
        $('.nacc > li#simpleSection').addClass('active');
    })


    $('#history-view').click(function(){
        if (!allowViewChange(this)) return;
        $('#technical-view').removeClass('active');
        showHistory();
        $('#simple-view').removeClass('active');
        $menu.removeClass('active');
        $('.contents').addClass('simple');
        $('.nacc > li').removeClass('active');
        $('.nacc > li#simpleSection').addClass('active');
    })


    $('#technical-view').click(function(){
        if (!allowViewChange(this)) return;
        $('#technical-view').addClass('active');
        $('#summary-heading').prop('hidden', true);
        hideHistory();
        $('#simple-view').removeClass('active');
        $menu.addClass('active');
        // $('.contents').css('margin-left', '190px')
        $('.contents').removeClass('simple');
        $('.nacc > li').removeClass('active');
        $('.nacc > li').not('#simpleSection').first().addClass('active');
        $('.menu').find('div').removeClass('active');
        $('.menu div:first-child').addClass('active');
        $(window).trigger('resize');
    })


    // $(window).on('scroll', function () {
    //     if ($(window).scrollTop() > menuOffsetTop - 20) $menu.addClass('fixed');
    //     else $menu.removeClass('fixed');
    // });
    // let interval = setInterval(function () {checkLocked(interval);}, 100); // do first run immediately
    let interval = null;
    function runRefinement(assistant, id) {
        recordOperation('refine', false, id);
        $.ajax({
            url: "/transparency/assistant/" + assistant + '/refine/' + id,
            method: "POST",
            contentType: "application/json",
            dataType: "json",
            headers: {"Authorization": "Bearer " + token},
            success: function (response) {},
            error: error_handler
        });
    }
    // Stable display-only ordering. The original section/field arrays remain
    // unchanged for editing, comparisons, and the server's save payload.
    const LONG_FIELD_LENGTH = 180;
    // Missing values are a presentation concern, not a stored field value.
    function isMissingFieldValue(value) {
        const normalized = String(value ?? '')
            .replace(/<\/?(?:p|div|span|br)\b[^>]*>/gi, '')
            .replace(/&(?:nbsp|#160|#x0*a0);/gi, ' ')
            .replace(/[\u200B\uFEFF]/g, '')
            .trim().toLowerCase();
        return normalized === '' || normalized === 'unknown';
    }
    function displayFieldHtml(value) {
        return isMissingFieldValue(value) ? '---' : markdownToHtml(String(value ?? ''));
    }
    function isLongFieldValue(type, value) {
        if (isMissingFieldValue(value)) return false;
        const kind = String(type || 'text').toLowerCase();
        if (/^(date|list:|unit|number|integer|float|boolean)/.test(kind)) return false;
        if (/^(long[-_ ]?text|textarea|multiline|text[-_ ]?long)$/.test(kind)) return true;
        const raw = String(value ?? '').trim();
        return raw.length >= LONG_FIELD_LENGTH || raw.split(/\r?\n/).filter(line => line.trim()).length > 1 ||
            /<(?:br|p|ul|ol|table|pre|blockquote|h[1-6]|img)\b/i.test(raw) || /!\[[^\]]*\]\(/.test(raw);
    }
    function classifyLongField($row, value, comparisonValue) {
        const kind = $row.attr('data-field-type');
        $row.toggleClass('is-long-field', isLongFieldValue(kind, value) || isLongFieldValue(kind, comparisonValue));
        $row.children('.field-editor-pane, .field-value:not(.comparison)')
            .toggleClass('is-missing-value', isMissingFieldValue(value));
        $row.children('.field-value.comparison')
            .toggleClass('is-missing-value', isMissingFieldValue(comparisonValue));
    }
    function orderFields($section) {
        if (!$section.length) return;
        const rows = $section.children('.field').get();
        const sorted = rows.slice().sort((a, b) =>
            Number(a.classList.contains('is-long-field')) - Number(b.classList.contains('is-long-field')) ||
            Number(a.dataset.fieldOrder) - Number(b.dataset.fieldOrder));
        // Move only out-of-order rows; do not rebuild editors or lose their data.
        sorted.forEach((row, i) => {
            const current = $section.children('.field').get(i);
            if (current !== row) current.before(row);
        });
    }
    function renderSection(section, index, comparedJson, is_logged_in, no_title=false, dataset="details"){
        let baseSection = comparedJson?.data?.find(item => item.name === section.name);
        let sectionTitle = section.name.replace(/_/g, " ").toUpperCase();
        let $section = $("<section>");
        if (!no_title) $section.append($("<h2>").text(sectionTitle));
        if (!section.value.length) $section.append($("<p>").text("No data provided."));
        section.value.forEach((sourceField, fieldIndex) => {
            // Editing a draft must not mutate the last server-confirmed data.
            const field = {...sourceField};
            field.type = field.type || "text";
            let $field = $("<div>").addClass("field").attr({
                'data-name': formatFieldName(field.name),
                'data-field-type': field.type,
                'data-field-order': index * 1000000 + fieldIndex
            });

            // field-name
            let $fieldName = $("<span>")
                .addClass("field-name")
                .text(" "+formatFieldName(field.name));



            // info-tooltip
            let $fieldInfo = $("<span>")
                .addClass("info-tooltip")
                .attr("data-tooltip", field.description)
                .html(getFieldIcon(field.name.toLowerCase()));
            $fieldInfo = $("<span>").addClass("field-info").append($fieldInfo).append($fieldName);
            let $fieldValue;

            if (field.type.startsWith("list:") && is_logged_in) {
                // Parse the raw list
                const rawOptions = field.type.replace("list:", "").split(",");
                const groups = []; // { label: "GroupName", options: [...] }
                let currentGroup = null;

                rawOptions.forEach(opt => {
                    if (opt.startsWith("#")) {
                        currentGroup = { label: opt.replace("#", ""), options: [] };
                        groups.push(currentGroup);
                    } else if (currentGroup) {
                        currentGroup.options.push(opt);
                    } else {
                        if (!groups[0]) groups.push({ label: "Options", options: [] });
                        groups[0].options.push(opt);
                    }
                });

                // Flatten for search but keep group context for rendering
                const allOptions = groups.flatMap(g => g.options);

                // Create wrapper and input
                const $wrapper = $("<div>").addClass("autocomplete-wrapper");
                const $input = $("<input>").addClass("autocomplete-input editable").attr({
                    type: "text",
                    value: field.value || "",
                    placeholder: "Type or select from list"
                });
                const $suggestions = $("<div>").addClass("autocomplete-suggestions").hide();

                $wrapper.append($input, $suggestions);
                $fieldValue = $wrapper;

                // Update suggestions with groups
                function updateSuggestions(filterText) {
                    const filter = filterText.toLowerCase().trim();
                    $suggestions.empty();

                    let hasMatches = false;

                    groups.forEach(group => {
                        const matchedOptions = group.options.filter(opt =>
                            filter === "" || opt.toLowerCase().includes(filter)
                        );
                        if (matchedOptions.length === 0) return;
                        hasMatches = true;

                        const $groupHeader = $("<div>")
                            .addClass("autocomplete-group-header")
                            .text(group.label);
                        $suggestions.append($groupHeader);

                        matchedOptions.forEach(opt => {
                            let displayHtml = opt;
                            const filterLower = filterText.toLowerCase().trim();
                            if (filterLower !== "") {
                                const index = opt.toLowerCase().indexOf(filterLower);
                                if (index !== -1) {
                                    const before = opt.slice(0, index);
                                    const match = opt.slice(index, index + filterLower.length);
                                    const after = opt.slice(index + filterLower.length);
                                    displayHtml = before + "<strong>" + match + "</strong>" + after;
                                }
                            }
                            const $sug = $("<div>")
                                .addClass("autocomplete-suggestion")
                                .html(displayHtml)
                                .attr("data-value", opt);
                            $sug.on("click", function() {
                                $input.val(opt);
                                $input.trigger('input');
                                field.value = opt;
                                $suggestions.hide();
                                updateDirtyUI();
                            });
                            $suggestions.append($sug);
                        });
                    });

                    if (!hasMatches) {
                        $suggestions.hide();
                    } else {
                        $suggestions.show();
                    }
                }

                // Show suggestions on focus/input
                $input.on("focus", function() { if (!this.readOnly) updateSuggestions($input.val()); });
                $input.on("input", function() {
                    updateSuggestions($input.val());
                    field.value = $input.val();
                    updateDirtyUI();
                });

                // Hide suggestions when clicking outside
                $(document).on("click", function(e) {
                    if (!$wrapper.is(e.target) && !$wrapper.has(e.target).length) {
                        $suggestions.hide();
                    }
                });

            } else if (field.type === 'date') {
                    $fieldValue = $("<input>", {type: "date", readonly: is_logged_in? false: true}).addClass("field-value").val(field.value || "");
                    $fieldValue.on("change", function () {field.value = $(this).val();});
                    if(is_logged_in) $fieldValue.attr("contenteditable", "true");

            }
            else if (field.type.startsWith('unit') && is_logged_in){
                const jsonLoad = JSON.parse(field.type.replace('unit:', ""));
                const units_symbol = jsonLoad.symbol;
                const units_name = jsonLoad.name;
                const value = String(field.value || "").match(/^(\d+)(.*)$/) || [];
                const number = value[1] || (isMissingFieldValue(field.value) ? '' : '0');
                const unit = value[2] || units_symbol[0];

                const $unit = $('<span>')
                    .attr('contenteditable', 'false')
                    .addClass('unit')
                    .css('position', 'absolute')
                    .text(unit)
                $fieldValue = $("<div>")
                    .addClass("field-value")
                    .attr("contenteditable", "true")
                    .html(number)
                    .append($unit);
                $fieldValue.on('input', function () {
                    const $field = $(this);
                    const $unit = $field.children('.unit');
                    const number = $field.contents()
                        .filter(function () { return this !== $unit[0]; })
                        .text()
                        .replace(/\u200B/g, '')
                        .trim();
                    // add an invisible character if empy (instead of <br>)
                    if (!number) {
                        $field.contents()
                            .filter(function () { return this.nodeName === 'BR'; })
                            .remove();
                        if (!$field.contents().filter(function () { return this.nodeType === Node.TEXT_NODE; }).length)
                        {
                            $unit.before(document.createTextNode('\u200B'));
                        }
                    }
                });
                // remove the invisible character on blur if there is content
                $fieldValue.on('blur', function () {
                    const $field = $(this);
                    const number = $field.contents()
                        .filter(function () { return this !== $unit[0]; })
                        .text()
                        .replace(/\u200B/g, '')
                        .trim();
                    if (number) {
                        $field.html($field.html().replace(/\u200B/g, ''));
                    }
                });
                const $select = $('<select>').attr('id', `${field.name}-unit-selector`).addClass('unit-selector');
                units_symbol.forEach((option, index) => {
                    $select.append($('<option>', {
                        value: option,
                        text: units_name[index]
                    }));
                });
                $select.val(unit);
                $select.on('change', function() {
                    $(this).parent().find('.field-value .unit').text(this.value);
                    updateDirtyUI();
                });
                $fieldValue = $fieldValue.add($select);
            }
            else {
                let displayHtml = field.value || "";
                if (!field.type.startsWith("list:") && field.type !== 'date') {
                    displayHtml = markdownToHtml(displayHtml);
                }
                $fieldValue = $("<span>").addClass("field-value").html(displayHtml);
                if(is_logged_in) $fieldValue.attr("contenteditable", "true");
            }

            if (!is_logged_in && isMissingFieldValue(field.value)) {
                $fieldValue = $('<span class="field-value is-missing-value">').text('---');
            }
            if(is_logged_in) $fieldValue.first().addClass("editable");

            // Editable field value
            if (dataset === "details" && !isMissingFieldValue(field.value)) {
                $('.menu').find('div').eq(index).find('.light').removeClass('square');
                $('.menu').find('div').eq(index).find('.light').addClass('arrow');
            }
            $field.append($fieldInfo).append($fieldValue);
            // hide or show params
            const fieldName = $fieldInfo.find('.field-name').text().trim().toLowerCase();
            if(dataset === "details" && fieldName === 'parameters'){
                let modelType =
                    $section.find('.field[data-name="Type"] .field-value:not(.field-missing-placeholder, .comparison)').text() ||
                    $section.find('.field[data-name="Type"] input').val();
                if (modelType) modelType = modelType.trim().toLowerCase()
                if (!modelType || !hasNumberOfParams.some(type => modelType.includes(type.toLowerCase()))){
                    $field.hide();
                }
                const $typeInput = $section.find('.field[data-name="Type"] input');
                if ($typeInput.length !== 0) {
                    $typeInput.on('input', function(){
                        const value = $(this).val().trim().toLowerCase();
                        if (hasNumberOfParams.some(type => value.includes(type.toLowerCase()))){
                            $('.field[data-name="Parameters"]').slideDown(400, function(){$(window).trigger('resize')});
                        }
                        else{
                            $('.field[data-name="Parameters"]').slideUp();
                        }
                    })
                }
            }
            $section.append($field);

            // compared value
            const baseField = baseSection?.value?.find(item => item.name === sourceField.name);
            if(baseField && baseField.value !== sourceField.value) {
                //console.log(baseSection.value[fieldIndex]);
                let $baseFieldValue = $("<span>")
                        .addClass("field-value")
                        .addClass("comparison").html(displayFieldHtml(baseField.value) || "");
                let $fieldBase = $("<span>")
                    .addClass("field-name")
                    .addClass("comparison")
                    .text((comparedJson?.message || comparedJson?.title || "compared model")+" by "+(comparedJson?.creator || "unknown"));

                $field.append($fieldBase);
                $field.append($baseFieldValue);
            }
            classifyLongField($field, sourceField.value, baseField?.value);
            if (is_logged_in) {
                registerField($field, $fieldValue, sourceField, field, section.name, dataset);
                classifyLongField($field, sourceField.value, baseField?.value);
            }
        });
        orderFields($section);
        if (is_logged_in){
            function positionUnitSelectors() {
                $section.find('.unit-selector').each(function () {
                    const $field = $(this).parent();
                    const $fieldUnit = $field.find('span.unit');
                    if (!$fieldUnit.length || !$fieldUnit.is(':visible')) return;
                    $(this).css({
                        top: $fieldUnit.position().top,
                        left: $fieldUnit.position().left,
                        height: $fieldUnit.outerHeight(),
                        width: $fieldUnit.outerWidth(),
                        width: $fieldUnit.outerWidth()+ parseFloat($fieldUnit.css('font-size')) + 'px'
                    });
                });
            }
            $(window).on('resize', positionUnitSelectors);
            $section.find('.unit-selector').each(function () {
                const $unit = $(this)
                const $field = $unit.parent();
                const $fieldValue = $field.find('.field-value').not('.comparison');
                $fieldValue.on('input',function(e) {
                    const $field = $(this).parent();
                    const $fieldUnit = $field.find('span.unit');
                    if (!$fieldUnit.length || !$fieldUnit.is(':visible')) return;
                    $unit.css({
                        top: $fieldUnit.position().top,
                        left: $fieldUnit.position().left,
                        height: $fieldUnit.outerHeight(),
                        width: $fieldUnit.outerWidth()+ parseFloat($fieldUnit.css('font-size')) + 'px'

                    });
                })
                // prevent non numbers
                $fieldValue.on('beforeinput', function (event) {
                    const e = event.originalEvent;
                    if (e?.data && /[^0-9]/.test(e.data)) {
                        event.preventDefault();
                    }
                });
            });

        }
        return $section;
    }
    function ownsCard() { return !!(token && cardJson && cardJson.creator === loggedUser); }

    function syncDraftPanel(data = cardJson) {
        if (!data) return;
        const draft = !String(data.description || '').trim();
        const energyVisible = $('#flash-container .refinement-energy-message').length > 0;
        // The refinement and energy panels take precedence over the draft bar.
        const showDraft = draft && !refining && !importing && !refinementStatusPending && !energyVisible;
        $('#model-pending')
            .text(showDraft ? 'This model card is a draft. Set a version to publish it. Unpublished cards can still be viewed via links, but are not searchable.' : '')
            .prop('hidden', !showDraft);
        // Keep consumption visible after publication, but remove the obsolete draft reminder.
        $('#flash-container .refinement-draft-status').prop('hidden', !draft);
    }

    function updateHeader(data) {
        if (data.title != null) $("#model-title").text(data.title);
        // A missing description is the existing server-side draft signal.
        const draft = !String(data.description || '').trim();
        const rawVersion = String(data.message || data.description || '').replace(/\[DRAFT\]/gi, '').trim();
        const version = !draft && rawVersion ? (/^version\b/i.test(rawVersion) ? rawVersion : `version ${rawVersion}`) : '';
        $("#model-description").text([version, data.creator ? "uploaded by " + data.creator : ""].filter(Boolean).join(' '));
        renderQuality(data);
        syncDraftPanel(data);
        if (compareto && comparedJson && (comparedJson.creator || comparedJson.title || comparedJson.message || comparedJson.description)) {
            const comparedVersion = String(comparedJson.message || comparedJson.description || comparedJson.title || "unknown").replace(/^version\s+/i, '').trim();
            $("#model-description-compare").text(`${comparedVersion||"Variation"}${comparedJson.creator ? " by " + comparedJson.creator : ""} is also shown for comparison`).prop("hidden", false).show();
        } else $("#model-description-compare").prop("hidden", true).hide();
    }

    async function normalRender(poll=null, pollRefinement=true) {
        if (poll) clearInterval(poll);
        const generation = ++renderGeneration;
        if (hasUnsaved()) return;
        $('body').removeClass('no-overflow');
        $('#card-locked').hide();
        try {
            const get = path => $.ajax({url: path, method: "GET", dataType: "json"});
            const optional = path => Promise.resolve(get(path)).catch(() => null);
            const loaded = await Promise.all([
                get("/transparency/card/" + id),
                optional("/transparency/card/simple/" + id),
                compareto ? optional("/transparency/card/" + compareto) : {},
                compareto ? optional("/transparency/card/simple/" + compareto) : {}
            ]);
            if (hasUnsaved()) return; // A background refresh must not replace active drafts.
            [cardJson, summaryJson, comparedJson, comparedJsonSimple] = loaded;
            if (compareto && !comparedJson) error_message("Could not load the compared version.");
            fieldStates.forEach(state => { releaseFieldToolbar(state); state.observer?.disconnect(); });
            fieldStates.clear();
            const owner = ownsCard();
            if (owner) { $('#reportCard').hide(); $('#deleteCard, #import-btn').show(); }
            // Defer the standalone draft warning until job/energy status is known.
            refinementStatusPending = !!(token && pollRefinement);
            updateHeader(cardJson);
            const $ul = $(".nacc").empty();
            $('#loading').hide();
            $('.menu .light').removeClass('arrow').addClass('square');
            cardJson.data.forEach((section, index) => {
                $ul.append($("<li>").append($("<div>").append(renderSection(section, index, comparedJson, owner))));
            });
            renderSummary();
            if (!$('.menu .light.arrow').length && owner) $('#modal-autocomplete-screen').css('display', 'flex');
            document.querySelectorAll('pre').forEach(block => {
                if (typeof hljs !== 'undefined') hljs.highlightElement(block);
                for (const attr of ['spellcheck', 'autocorrect', 'autocapitalize', 'translate']) block.setAttribute(attr, 'off');
            });
            // Keep the existing MediumEditor toolbar and table controls.
            // Init while the original editable selectors are present, then lock fields.
            initMediumEditor();
            initTableControls();
            fieldStates.forEach(state => { setEditing(state, false); state.baseline = readField(state); });
            $('#simple-view').trigger('click');
            if (token && pollRefinement) _renderWhileRefine();
        } catch (error) {
            $('#loading').hide();
            error_message(error?.responseJSON?.error || "Could not load the model card.");
        }
    }

    function renderSummary() {
        const $li = $("<li>").attr('id', 'simpleSection');
        if (summaryJson?.data) {
            // The Summary has no section headings: show all short fields first,
            // across its source sections, while retaining each field's save identity.
            const $summary = $('<section class="summary-fields">');
            summaryJson.data.forEach((section, index) => {
                const $section = renderSection(section, index, comparedJsonSimple, ownsCard(), true, 'summary');
                $summary.append($section.children('.field'));
            });
            if (!$summary.children('.field').length) $summary.append($('<p>').text('No data provided.'));
            orderFields($summary);
            $li.append($('<div>').append($summary));
        } else $li.append($("<section>").text("Summary is not available."));
        $(".nacc").append($li);
    }
    normalRender();
    function _renderWhileRefine(){
        const pending = new Map();
        let refineStarted = false;
        let importStarted = false;
        let inFlight = false;
        let timer;
        const normalize = value => String(value || '').replaceAll('_', ' ').trim().toLowerCase();
        const dots = () => $('<span class="refine-dots" aria-hidden="true"><i></i><i></i><i></i></span>');
        let total = 0;

        function startRefine() {
            refining = true;
            refineStarted = true;
            recordOperation('refine');
            refinementStatusPending = false;
            $('#flash-container .refinement-energy-message').remove();
            syncDraftPanel();
            $('body').addClass('is-refining');
            $('#technical-view').trigger('click');
            // Disable all edits, including Summary; keep the compared values intact.
            fieldStates.forEach(state => { setEditing(state, false); state.observer?.disconnect(); });
            fieldStates.clear();
            $('.field-actions').hide();
            updateDirtyUI();
            $('.contents .nacc > li:not(#simpleSection)').each(function () {
                const $section = $(this);
                const section = normalize($section.find('h2').first().text());
                const fields = new Map();
                pending.set(section, fields);
                $section.find('.field').each(function () {
                    const $field = $(this);
                    const field = normalize($field.find('.field-name').first().text());
                    const $pane = $field.children('.field-editor-pane');
                    const $value = $field.find('.field-value:not(.comparison), .autocomplete-wrapper').first();
                    const $loader = $('<span class="fieldLoader refine-field-loader" role="status" aria-label="Refining field">').append(dots());
                    if ($pane.length) $pane.removeClass('shows-missing-value is-missing-value').empty().append($('<span class="field-value">').append($loader));
                    else $value.replaceWith($('<span class="field-value">').append($loader));
                    fields.set(field, $field);
                    total++;
                });
            });
            $('.menu > div').each(function () {
                const $item = $(this);
                const section = normalize($item.children('span').not('.light').text());
                if (pending.get(section)?.size) {
                    $item.addClass('section-refining').append($('<span class="sectionLoader refine-section-loader" aria-label="Refining section" role="status">').append(dots()));
                }
            });
            $('#agent-info').empty().append(
                $('<div class="refine-status-row">').append(dots(), $('<span id="refine-percent-wrapper">').append(document.createTextNode('An agent is refining the card: '), $('<strong id="refine-percent">').text('0%'))),
                $('<div class="refine-progress" role="progressbar" aria-label="Card refinement" aria-valuemin="0" aria-valuemax="100" aria-valuenow="0">').append($('<div class="refine-progress-fill">'))
            ).addClass('active');
        }

        function updateProgress() {
            const remaining = [...pending.values()].reduce((sum, fields) => sum + fields.size, 0);
            const percent = total ? Math.round((total - remaining) / total * 100) : 0;
            $('#refine-percent').text(`${percent}%`);
            $('.refine-progress').attr('aria-valuenow', percent).find('.refine-progress-fill').css('width', `${percent}%`);
            $('.menu > div.section-refining').each(function () {
                const $item = $(this);
                const section = normalize($item.children('span').not('.light, .sectionLoader').text());
                if (!pending.get(section)?.size) {
                    $item.removeClass('section-refining').find('.sectionLoader').remove();
                    $item.find('.light').removeClass('square').addClass('arrow');
                }
            });
        }

        function stopPolling() { clearInterval(timer); }
        function poll() {
            if (inFlight) return;
            inFlight = true;
            $.ajax({
                url: "/transparency/job/" + id,
                method: "GET",
                headers: {"Authorization": "Bearer " + token},
                contentType: "application/json",
                dataType: "json",
                success: function (job) {
                    inFlight = false;
                    const kind = operationKind(job?.operation);
                    if (kind === 'import') {
                        if (!importStarted) {
                            importStarted = true;
                            importing = true;
                            recordOperation('import');
                            $('#flash-container .refinement-energy-message').remove();
                            $('#agent-info').empty().append($('<div class="refine-status-row">').append(dots(), 'Importing information from the source…')).addClass('active');
                            syncDraftPanel();
                        }
                        return;
                    }
                    if (kind !== 'refine') {
                        stopPolling();
                        if ((refineStarted || importStarted) && !hasUnsaved()) {
                            recordOperation(refineStarted ? 'refine' : 'import', true);
                            // Reload server-confirmed results, then retrieve the matching completion flash.
                            window.location.reload();
                        } else if (ownsCard()) render_emissions_flash();
                        else {
                            refinementStatusPending = false;
                            syncDraftPanel();
                        }
                        return;
                    }
                    if (!refineStarted) {
                        if (hasUnsaved()) return;
                        startRefine();
                    }
                    for (const [sectionName, fields] of Object.entries(job.data || {})) {
                        const section = normalize(sectionName);
                        const pendingFields = pending.get(section);
                        if (!pendingFields) continue;
                        for (const [fieldName, value] of Object.entries(fields || {})) {
                            const field = normalize(fieldName);
                            const $field = pendingFields.get(field);
                            if (!$field) continue;
                            $field.find('.field-value:not(.comparison)').first().html(displayFieldHtml(value));
                            $field.children('.comparison').remove();
                            const base = comparedJson?.data?.find(s => normalize(s.name) === section)?.value?.find(f => normalize(f.name) === field);
                            if (base && base.value !== value) {
                                $field.append($('<span class="field-name comparison">').text(formatFieldName(field) + ' for version ' + (comparedJson.message || comparedJson.title || 'compared model') + ' by ' + (comparedJson.creator || 'unknown')),
                                    $('<span class="field-value comparison">').html(displayFieldHtml(base.value)));
                            }
                            classifyLongField($field, value, base?.value);
                            pendingFields.delete(field);
                        }
                        const $section = $('.contents .nacc > li:not(#simpleSection) section').filter(function () {
                            return normalize($(this).find('h2').first().text()) === section;
                        });
                        $section.each(function () { orderFields($(this)); });
                    }
                    updateProgress();
                },
                error: function (xhr, status, error) {
                    inFlight = false;
                    stopPolling();
                    if (refineStarted || importStarted) {
                        importing = false;
                        refining = false;
                        refinementStatusPending = false;
                        syncDraftPanel();
                        $('body').removeClass('is-refining');
                        $('#agent-info').empty().removeClass('active');
                        normalRender(null, false);
                    } else if (ownsCard()) render_emissions_flash();
                    else {
                        refinementStatusPending = false;
                        syncDraftPanel();
                    }
                    error_handler(xhr, status, error);
                }
            });
        }
        timer = setInterval(poll, 2000);
        poll();
    }
    function checkLocked(interval) {
        $.ajax({
            url: "/transparency/card/" + id + "/locked",
            method: "GET",
            contentType: "application/json",
            dataType: "json",
            success: function (jsonData) {
                if (jsonData !== "") {
                    $('#card-locked').css('display','flex');
                    $('#lock-msg-text').html(jsonData);
                    $('body').addClass('no-overflow');
                    $('#loading').hide();
                } else {
                    if (readOperation()?.kind === 'import') recordOperation('import', true);
                    importing = false;
                    $('#agent-info').empty().removeClass('active');
                    normalRender(interval);
                }
            },
            error: function (xhr, status, error) {
                try {
                    const resp = JSON.parse(xhr.responseText);
                    if (interval) clearInterval(interval);
                    importing = false;
                    $('#agent-info').empty().removeClass('active');
                    syncDraftPanel();
                    $('#model-title').remove();
                    $('#loading').hide();
                    $('#loading').hide();
                    $('#share-options').hide();
                    $('#edit-options').hide();
                    $('#deleteCard').hide();
                    $('#reportCard').show();
                    $('.example_button').css('pointer-events', 'none');
                    if(resp.error || error) error_handler(xhr, status, error);
                } catch (e) { error_message(""); }
            }
        });
    }

    if(token)
        $.ajax({
            url: "/transparency/assistants",
            method: "GET",
            headers: {"Authorization": "Bearer " + token},
            success: function (response) {
                $(".assistants_wrapper").each(function () {
                    const $container = $(this);
                    $.each(response, function (index, item) {
                        const $tempDiv = $("<div>").html(item.desc);
                        const title = $tempDiv.find("h1").prop("outerHTML") || "";
                        $tempDiv.find("h1").remove();
                        const description = $.trim($tempDiv.text());
                        const $card = $("<button>", {
                            id: item.name,
                            class: "card-button button",
                            attr: {"data-type": "url"},
                            html: `<div class="desc">${title}</div>`//+`<div class="tooltip">${description}</div>`
                        });
                        $container.append($card);
                    });
                });
                syncImportSource();
            },
            error: error_handler
        });

    if(token) $("#edit-options").show();

$('.contents').on('click', '.refine-field', async function () {
    const container = $(this).parent();

    const section_name = $('.menu').find('.active span:eq(1)').text().trim().toLowerCase();
    const field_name = container.find('.field-info .field-name').text().trim().toLowerCase();
    const field_value_el = container.find('.field-value');

    const field_value = field_value_el.text().trim().toLowerCase();
    const assistant = 'agent';

    const response = await fetch(
        "/transparency/assistant/" + assistant + '/refinefield/' + id,
        {
            method: "POST",
            headers: {
                "Content-Type": "application/json",
                "Authorization": "Bearer " + token
            },
            body: JSON.stringify({ value: field_value })
        }
    );

    const reader = response.body.getReader();
    const decoder = new TextDecoder();

    let buffer = "";
    let fullText = field_value_el.html() + "<br><br>";

    while (true) {
        const { done, value } = await reader.read();
        if (done) break;

        buffer += decoder.decode(value, { stream: true });

        const lines = buffer.split("\n");
        buffer = lines.pop();

        for (const line of lines) {
            if (!line.trim()) continue;

            try {
                const json = JSON.parse(line);
                const content = json.message.content

                if (content) {
                    fullText += content;
                    field_value_el.html(fullText);
                }
            } catch (e) {
                console.error("Parse error:", line);
            }
        }
    }
});

    // Mount the existing MediumEditor toolbar in the focused field's editing bar.
    // The editor may share one toolbar across several fields. Move the original
    // node (not a clone) so custom buttons, link forms and extension handlers survive.
    const toolbarHomes = new WeakMap();
    function releaseFieldToolbar(state) {
        const toolbar = state.$format?.children('.medium-editor-toolbar')[0];
        if (!toolbar) return;
        const home = toolbarHomes.get(toolbar);
        toolbar.classList.remove('trai-inline-editor-toolbar', 'medium-editor-toolbar-active');
        (home?.isConnected ? home : document.body).appendChild(toolbar);
    }
    function mountFieldToolbar(state) {
        if (!state.editing || !state.richText || !state.$format) return;
        const element = state.$controls.first()[0];
        const Editor = window.MediumEditor;
        const editor = Editor?.getEditorFromElement?.(element);
        const extension = editor?.getExtensionByName?.('toolbar');
        const index = element.getAttribute('data-medium-editor-editor-index');
        const toolbar = extension?.getToolbarElement?.() ||
            (index != null ? document.getElementById('medium-editor-toolbar-' + index) : null);
        if (!toolbar) return;
        if (!toolbarHomes.has(toolbar)) toolbarHomes.set(toolbar, toolbar.parentNode);
        if (toolbar.parentNode !== state.$format[0]) state.$format[0].appendChild(toolbar);
        toolbar.classList.add('trai-inline-editor-toolbar');
    }

    // Per-field edit states; the server's whole-card PUT receives only the
    // selected draft changes overlaid on the last successfully saved snapshot.
    function registerField($row, $controls, source, draft, sectionName, dataset) {
        const state = {$row, $controls, source, draft, sectionName, dataset, editing: false};
        const $actions = $('<div class="field-actions">');
        state.$edit = $('<button type="button" class="field-edit"><i class="fa-solid fa-pen" aria-hidden="true"></i> Edit</button>');
        state.$save = $('<button type="button" class="field-save" hidden><i class="fa-solid fa-floppy-disk" aria-hidden="true"></i> Save</button>');
        state.$cancel = $('<button type="button" class="field-cancel" hidden><i class="fa-solid fa-xmark" aria-hidden="true"></i> Cancel</button>');
        state.$error = $('<div class="field-save-error" role="alert" hidden>');
        // Keep the toolbar inside the value pane, separate from editable content.
        const $pane = $('<div class="field-editor-pane">');
        if (!$controls.first().is('input, .autocomplete-wrapper') && !$controls.filter('select').length) $pane.addClass('field-editor-scroll');
        $controls.first().before($pane);
        state.richText = $controls.first().is('[contenteditable]') && !$controls.first().is('input') && !$controls.filter('select').length;
        state.$format = $('<div class="field-format-options" hidden>');
        state.$undo = $('<span class="field-undo-hint" hidden>').text('Ctrl+Z to undo');
        state.$actionButtons = $('<div class="field-action-buttons">').append(state.$edit, state.$save, state.$cancel);
        state.$pane = $pane;
        state.$placeholder = $('<span class="field-value field-missing-placeholder" hidden>').text('---');
        $pane.append($actions.append(state.$format, state.$undo, state.$actionButtons), $controls, state.$placeholder);
        $row.addClass('has-field-editor').append(state.$error);
        if (state.richText) {
            $controls.first().on('focusin mouseup keyup', () => mountFieldToolbar(state));
        }
        if ($controls.first().is('[contenteditable]') && !$controls.first().is('input')) {
            state.observer = new MutationObserver(() => { if (state.editing && !saving) updateDirtyUI(); });
            state.observer.observe($controls.first()[0], {childList:true, subtree:true, characterData:true, attributes:true});
        }
        fieldStates.add(state);
        syncMissingDisplay(state);
        state.$edit.on('click', () => {
            if (saving || refining || importing) return;
            if (state.editing) { if (!isDirty(state)) setEditing(state, false); return; }
            setEditing(state, true);
            const $focus = $controls.filter('input, [contenteditable="true"]').add($controls.find('input')).first();
            $focus.trigger('focus');
            mountFieldToolbar(state);
            $(window).trigger('resize');
        });
        state.$save.on('click', () => saveFields([state]));
        state.$cancel.on('click', () => { if (!saving) { resetField(state); state.$edit.trigger('focus'); } });
        $row.on('input change blur', '.editable, .unit-selector, .autocomplete-input', updateDirtyUI);
    }

    function readField(state) {
        const {$controls, draft} = state;
        if (draft.type.startsWith('list:')) return String($controls.find('input').val() ?? '');
        if (draft.type === 'date') return String($controls.first().val() ?? '');
        if (draft.type.startsWith('unit')) {
            const $value = $controls.first();
            const number = $value.contents().filter(function() {return !$(this).is('.unit');}).text().replace(/\u200B/g, '').trim();
            return number ? number + $value.find('.unit').text() : '';
        }
        return htmlToMarkdown($controls.first().html() || '');
    }

    function syncMissingDisplay(state) {
        const missing = isMissingFieldValue(state.source.value);
        const show = missing && !state.editing;
        state.$pane.toggleClass('is-missing-value', missing).toggleClass('shows-missing-value', show);
        state.$placeholder.prop('hidden', !show);
    }

    function setEditing(state, active) {
        if (!active) releaseFieldToolbar(state);
        state.editing = active;
        state.$format.prop('hidden', !active || !state.richText);
        state.$undo.prop('hidden', !active);
        state.$row.toggleClass('is-editing', active);
        state.$edit.html(active ? '<i class="fa-solid fa-check" aria-hidden="true"></i> Done' : '<i class="fa-solid fa-pen" aria-hidden="true"></i> Edit');
        const $value = state.$controls.first();
        if ($value.is('[contenteditable]') && !$value.is('input')) $value.attr('contenteditable', String(active));
        if ($value.is('input')) $value.removeAttr('contenteditable');
        $value.filter('input').add($value.find('input')).prop('readonly', !active);
        if ($value.is('[contenteditable]') && !$value.is('input')) $value.attr('tabindex', active ? '0' : '-1');
        state.$controls.filter('select').prop('disabled', !active);
        if (!active) $value.find('.autocomplete-suggestions').hide();
        // MediumEditor remains initialized; only the actively edited value is writable.
        if ($value.is('[contenteditable]') && !$value.is('input')) {
            if (active) $value.removeAttr('data-disable-toolbar');
            else $value.attr('data-disable-toolbar', 'true');
        }
        syncMissingDisplay(state);
        syncFieldActions(state);
    }

    function resetField(state) {
        const {$controls, source, draft} = state;
        const value = String(source.value ?? '');
        draft.value = value;
        if (draft.type.startsWith('list:')) $controls.find('input').val(value).trigger('input');
        else if (draft.type === 'date') $controls.first().val(value);
        else if (draft.type.startsWith('unit')) {
            const config = JSON.parse(draft.type.replace('unit:', ''));
            const match = value.match(/^(\d+)(.*)$/) || [];
            const unit = match[2] || config.symbol[0];
            $controls.first().empty().append(document.createTextNode(match[1] || (isMissingFieldValue(value) ? '' : '0')), $('<span class="unit" contenteditable="false">').css('position','absolute').text(unit));
            $controls.filter('select').val(unit);
        } else $controls.first().html(markdownToHtml(value));
        state.baseline = readField(state);
        state.$error.prop('hidden', true).empty();
        setEditing(state, false);
        updateDirtyUI();
    }

    function isDirty(state) { return state.editing && readField(state) !== state.baseline; }
    function dirtyFields() { return [...fieldStates].filter(isDirty); }
    function hasUnsaved() { return saving || dirtyFields().length > 0; }
    function syncFieldActions(state) {
        const dirty = isDirty(state);
        state.$row.toggleClass('has-unsaved', dirty);
        state.$edit.prop('hidden', dirty);
        state.$save.add(state.$cancel).prop('hidden', !dirty);
    }
    function updateDirtyUI() {
        for (const state of fieldStates) syncFieldActions(state);
        const count = dirtyFields().length;
        $('#save-all-label').text(`Save all (${count} ${count === 1 ? 'field' : 'fields'})`);
        $('#saveJson').attr({'data-dirty-count': count, 'aria-label': $('#save-all-label').text(), title: $('#save-all-label').text()}).toggle(count > 0).prop('disabled', saving);
    }

    function updateFieldComparison(state) {
        const compared = state.dataset === 'summary' ? comparedJsonSimple : comparedJson;
        const base = compared?.data?.find(section => section.name === state.sectionName)?.value?.find(field => field.name === state.source.name);
        state.$row.children('.comparison').remove();
        if (base && base.value !== state.source.value) {
            state.$row.append($('<span class="field-name comparison">').text(`${compared.message || compared.title || 'Compared version'}${compared.creator ? ' by ' + compared.creator : ''}`),
                $('<span class="field-value comparison">').html(displayFieldHtml(base.value)));
        }
    }

    function updateMenuStatus() {
        $('.menu .light').removeClass('arrow').addClass('square');
        cardJson.data.forEach((section, index) => {
            if (section.value.some(field => !isMissingFieldValue(field.value))) {
                $('.menu > div').eq(index).find('.light').removeClass('square').addClass('arrow');
            }
        });
    }

    async function saveFields(states) {
        if (saving || refining || importing) return false;
        if (!ownsCard()) return false;
        const changes = states.filter(isDirty).map(state => ({state, value: readField(state)}));
        if (!changes.length) { states.forEach(state => setEditing(state, false)); updateDirtyUI(); return true; }
        saving = true;
        // Freeze all editing controls during a request so a newer draft cannot be lost.
        const open = [...fieldStates].filter(state => state.editing);
        open.forEach(state => setEditing(state, false));
        $('.field-actions button, #saveJson, #unsaved-discard, #unsaved-cancel').prop('disabled', true);
        let succeeded = true;
        try {
            for (const dataset of ['details', 'summary']) {
                const batch = changes.filter(change => change.state.dataset === dataset);
                if (!batch.length) continue;
                const model = dataset === 'details' ? cardJson : summaryJson;
                const payload = JSON.parse(JSON.stringify(model.data.filter(section => section.name !== 'history')));
                for (const {state, value} of batch) {
                    const field = payload.find(section => section.name === state.sectionName)?.value.find(field => field.name === state.source.name);
                    if (!field) throw new Error('Field no longer exists in the saved card.');
                    field.value = value;
                }
                // Summary PUT follows the existing GET /card/simple/:id route.
                // Backend support for this method is not present in the supplied files.
                const url = dataset === 'details' ? `/transparency/card/${id}` : `/transparency/card/simple/${id}`;
                const response = await $.ajax({url, method: 'PUT', contentType: 'application/json', headers: {'Authorization': 'Bearer ' + token}, data: JSON.stringify(payload)});
                for (const {state, value} of batch) {
                    state.source.value = value;
                    state.draft.value = value;
                    state.baseline = readField(state);
                    syncMissingDisplay(state);
                    updateFieldComparison(state);
                    const comparison = (dataset === 'summary' ? comparedJsonSimple : comparedJson)?.data
                        ?.find(section => section.name === state.sectionName)?.value?.find(field => field.name === state.source.name);
                    classifyLongField(state.$row, value, comparison?.value);
                    state.$error.prop('hidden', true).empty();
                    const i = open.indexOf(state); if (i !== -1) open.splice(i, 1);
                }
                if (dataset === 'details') {
                    if (response && typeof response === 'object') {
                        for (const key of ['title','message','description','creator','quality','energy','history']) if (response[key] !== undefined) cardJson[key] = response[key];
                        updateHeader(cardJson);
                    }
                    updateMenuStatus();
                }
            }
        } catch (error) {
            succeeded = false;
            const message = error?.responseJSON?.error || error?.message || 'Could not save changes. Your edits have been retained.';
            changes.filter(({state}) => open.includes(state)).forEach(({state}) => state.$error.text(message).prop('hidden', false));
            if ($('#unsaved-screen').is(':visible')) $('#unsaved-error').text(message).prop('hidden', false);
            else error_message(message);
        } finally {
            saving = false;
            const sections = new Set(changes.map(({state}) => state.$row.parent()[0]));
            sections.forEach(section => orderFields($(section)));
            open.forEach(state => setEditing(state, true));
            $('.field-actions button, #saveJson, #unsaved-discard, #unsaved-cancel').prop('disabled', false);
            updateDirtyUI();
        }
        return succeeded;
    }

    $('#saveJson').on('click', () => saveFields(dirtyFields()));

    function openUnsaved(action, viewChange = false) {
        pendingAction = action;
        $('#unsaved-message').text(viewChange
            ? 'You have unsaved edits. Discard them and switch views, or cancel to keep editing.'
            : 'You have unsaved edits. Keep editing to save them, or discard them and continue.');
        $('#unsaved-cancel').text(viewChange ? 'Cancel' : 'Keep editing');
        $('#unsaved-discard').prop('hidden', false);
        $('#unsaved-error').prop('hidden', true).empty();
        $('#unsaved-screen').css('display', 'flex');
        $('#unsaved-cancel').trigger('focus');
    }
    function allowViewChange(target) {
        if (replayingAction || !hasUnsaved()) return true;
        if (saving || $(target).hasClass('active')) return false;
        openUnsaved(() => $(target).trigger('click'), true);
        return false;
    }
    function closeUnsaved() {
        $('#unsaved-screen').hide();
        pendingAction = null;
    }
    function continueAction() {
        const action = pendingAction;
        closeUnsaved();
        if (!action) return;
        replayingAction = true;
        try { action(); } finally { replayingAction = false; }
    }
    $('#unsaved-cancel').on('click', () => { if (!saving) closeUnsaved(); });
    $('#unsaved-discard').on('click', () => {
        if (saving) return;
        [...fieldStates].filter(state => state.editing).forEach(resetField);
        continueAction();
    });
    $('#unsaved-screen').on('click', e => e.stopPropagation());
    document.addEventListener('keydown', e => {
        if (e.key === 'Escape' && $('#unsaved-screen').is(':visible')) {
            e.preventDefault(); e.stopImmediatePropagation();
            if (!saving) closeUnsaved();
        }
    }, true);
    document.addEventListener('click', e => {
        if (replayingAction || !hasUnsaved()) return;
        const target = e.target.closest?.('a[href], #account-btn, #cardClone, #deleteCard, #confirm-delete-btn, .modal_refine, .modal_autocomplete, #modal_refine, #modal_autocomplete, #modal-refine-screen .card-button, #modal-autocomplete-screen .card-button, #import-local-card');
        if (!target) return;
        if (target.matches('a[href]')) {
            const href = target.getAttribute('href');
            if (target.closest('[contenteditable="true"], .medium-editor-toolbar') || !href || href.startsWith('#') || target.target === '_blank' || target.hasAttribute('download')) return;
        }
        e.preventDefault(); e.stopImmediatePropagation();
        if (saving) return;
        openUnsaved(() => target.click());
    }, true);
    // Browser security rules require a native confirmation for reload, close,
    // browser Back, or external script-driven navigation.
    window.addEventListener('beforeunload', event => {
        if (hasUnsaved()) { event.preventDefault(); event.returnValue = ''; }
    });

    const downloadBtn = document.getElementById("downloadCard");
    const downloadMenu = document.getElementById("downloadDropdown");

    $(downloadBtn).on("click", function() {
        const isOpen = downloadMenu.style.display === "block";
        downloadMenu.style.display = isOpen ? "none" : "block";
        if(isOpen) return;
        const closeMenu = (event) => {
            if(downloadBtn.contains(event.target)) return;
            if(downloadMenu.contains(event.target)) return;
            downloadMenu.style.display = "none";
            document.removeEventListener("click", closeMenu);
        }
        $(document).on("click", closeMenu);
    });

    $(downloadMenu).on("click", e => {
        downloadMenu.style.display = "none";
        const item = e.target.closest(".download-dropdown-item");
        if (!item) return;
        const format = item.getAttribute("data-format");
        const url = "/transparency/card/" + id + "/download/" + format
        $.ajax({
            url: url,
            method: "GET",
            success: function (response) {window.location = url},
            error: error_handler
        });
    });

    const assistBtn = document.getElementById("assistCard");
    const assistMenu = document.getElementById("assistDropdown");
    $(assistBtn).on("click", function() {
        const isOpen = assistMenu.style.display === "block";
        assistMenu.style.display = isOpen ? "none" : "block";
        if(isOpen) return;
        const closeMenu = (event) => {
            if(assistBtn.contains(event.target)) return;
            if(assistMenu.contains(event.target)) return;
            assistMenu.style.display = "none";
            document.removeEventListener("click", closeMenu);
        };
        $(document).on("click", closeMenu);
    });
    $(assistMenu).on("click", function(e) {
        const item = e.target.closest(".download-dropdown-item, .modal_autocomplete, .modal_refine");
        if(!item) return;
        assistMenu.style.display = "none";
        if(item.classList.contains("modal_autocomplete")) $('#modal-autocomplete-screen').css('display' , 'flex');
        else if(item.classList.contains("modal_refine")) $('#modal-refine-screen').css('display' , 'flex');
    });

    $("#cardClone").click(function () {
        if(!token) {
            error_message("You must be logged in to clone a card. Either your session expired or the service temporarily became unavailable, and you need to log in again.");
            return;
        }
        $("#cardClone").prop("disabled", true).text("Cloning...");
        $.ajax({
            url: "/transparency/card/" + id + "/clone",
            method: "POST",
            contentType: "application/json",
            headers: { "Authorization": "Bearer " + token },
            success: function (newId) {window.location.href = "model_card.html?id=" + newId;},
            error: function (xhr, status, error) {
                $("#cardClone").prop("disabled", false).text("Clone");
                error_handler(xhr, status, error);
            }
        });
    });

    $("#modal_autocomplete").click(function () {$('#modal-autocomplete-screen').css('display' , 'flex');});
    $("#modal_refine").click(function () { $('#modal-refine-screen').css('display' , 'flex');});
    let deleteLookup = 0;
    let deleteParentId = null;
    let deleting = false;

    function findParentVersion(response, currentId) {
        const idOf = value => {
            const raw = value && typeof value === 'object' ? (value.id ?? value.card_id ?? value.cardId ?? value.model_card_id) : value;
            return (typeof raw === 'number' || typeof raw === 'string') && /^[0-9]+$/.test(String(raw)) ? String(raw) : null;
        };
        const current = idOf(currentId);
        if (!current) return null;
        const parents = new Set();
        const add = value => {
            if (Array.isArray(value)) { value.forEach(add); return; }
            const parent = idOf(value);
            if (parent && parent !== current && Number(parent) > 0) parents.add(parent);
        };
        const parentOf = row => row.parent_id ?? row.parentId ?? row.parent_card_id ?? row.parentCardId ?? row.parent_version_id ?? row.parent_version ?? row.parent ?? row.parents ?? row.parent_ids;
        // Top-level explicit parent is scoped by GET /card/history/:id.
        if (response && typeof response === 'object' && !Array.isArray(response)) add(parentOf(response));
        const seen = new Set();
        function visit(row, keyedId = null) {
            if (!row || typeof row !== 'object' || seen.has(row)) return;
            seen.add(row);
            if (Array.isArray(row)) { row.forEach(item => visit(item)); return; }
            const child = idOf(row.child_id ?? row.childId ?? row.child ?? row.child_card_id ?? row.card_id ?? row.id ?? row.cardId ?? keyedId);
            if (child === current) add(parentOf(row));
            // Graphs may encode an explicitly named child/parent pair or a
            // relation with documented direction. Never pick an arbitrary neighbor.
            const relation = String(row.relation ?? row.type ?? '').toLowerCase().replace(/[- ]/g, '_');
            if (relation === 'parent_of' && idOf(row.target) === current) add(row.source);
            if (relation === 'child_of' && idOf(row.source) === current) add(row.target);
            Object.entries(row).forEach(([key, value]) => {
                if (value && typeof value === 'object') visit(value, /^[0-9]+$/.test(key) ? key : null);
            });
        }
        const history = response?.history;
        if (history && typeof history === 'object' && !Array.isArray(history)) {
            const scope = idOf(history.id ?? history.card_id ?? history.cardId);
            if (!scope || scope === current) add(parentOf(history));
        }
        visit(history ?? response);
        // If multiple parents are returned, don't choose one without a clear relation.
        return parents.size === 1 ? [...parents][0] : null;
    }

    $("#deleteCard").click(async function () {
        if (deleting) return;
        const lookup = ++deleteLookup;
        deleteParentId = null;
        $('#delete-parent-link').prop('hidden', true).removeAttr('href');
        $('#delete-confirm-screen').css('display', 'flex');
        $('#confirm-delete-btn').prop('disabled', true);
        $('#delete-history-status').text('Checking for a parent version…');
        try {
            const result = await $.ajax({url: '/transparency/card/history/' + id, method: 'GET', dataType: 'json', headers: token ? {'Authorization': 'Bearer ' + token} : {}});
            if (lookup !== deleteLookup) return;
            deleteParentId = findParentVersion(result, id);
            $('#delete-history-status').text(deleteParentId ? 'You can return to the parent version after deletion.' : '');
        } catch (error) {
            if (lookup !== deleteLookup) return;
            $('#delete-history-status').text('Could not load version history. You can still delete this card and return Home.');
        } finally {
            if (lookup === deleteLookup) $('#confirm-delete-btn').prop('disabled', false);
        }
    });
    $("#reportCard").click(function () {$('#report-confirm-screen').css('display', 'flex');});
    $(".delete-confirm-screen").not("#unsaved-screen").click(function (e) { if ($(e.target).is(this)) $(this).hide(); });
    $('#confirm-delete-btn').on('click', function () {
        if (deleting || this.disabled) return;
        deleting = true;
        const parentId = deleteParentId;
        $('#confirm-delete-btn').prop('disabled', true);
        $('#delete-confirm-screen').hide();
        $.ajax({
            url: '/transparency/card/' + id,
            method: 'DELETE',
            headers: {'Authorization': 'Bearer ' + token},
            success: function () {
                if (parentId) $('#delete-parent-link').attr('href', 'model_card.html?id=' + encodeURIComponent(parentId)).prop('hidden', false);
                $('#delete-success-screen').css('display', 'flex');
            },
            error: function(xhr, status, error) {
                deleting = false;
                $('#confirm-delete-btn').prop('disabled', false);
                error_handler(xhr, status, error);
            }
        });
    });
    $('#confirm-report-btn').on('click', function () {
        $('#report-confirm-screen').css('display', 'none');
        $.ajax({
            url: "/transparency/card/" + id + "/report", // report card id
            method: "POST",
            contentType: "application/json",
            dataType: "json",
            data: JSON.stringify($("#report-text").val()),
            headers: {"Authorization": "Bearer " + token},
            success: function (response) {
                const screen = $('#report-success-screen');
                screen.css('display' , 'flex');
                $('#report-success-btn').on('click', function () { screen.css('display', 'none')});
            },
            error: error_handler
        });
    });

    $(document).on("click", ".card-button", function () {
        if ($(this).parents('#modal-refine-screen').length) {
            if (importing || refining || saving) return;
            const assistant = $(this).attr("id");
            $('#modal-refine-screen').css('display' , 'none');
            $.ajax({
                url: "/transparency/card/" + id + "/clone",
                method: "POST",
                headers: { "Authorization": "Bearer " + token },
                success: function (newId) {
                    runRefinement('agent', newId);
                    window.open("model_card.html?id=" + newId + "&compareto=" + id, "_blank");
                }
            });
            return;
        }
        else if ($(this).parents('#modal-autocomplete-screen').length && ($(this).attr('data-type')==='pdf' || $(this).attr('data-type')==='url')) {
            if (importing || refining || saving || !ownsCard()) return;
            // Also handle programmatically dispatched clicks on the old assistant button.
            if (importMode === 'url' && detectServiceCard($('#card-url').val())) { importServiceCard(); return; }
            let assistant = $(this).attr("id");
            const sourceMode = importMode;
            const sourcePayload = sourceMode === 'url' ? $('#card-url').val() : uploaded_file;
            if (!sourcePayload || !String(sourcePayload).trim()) { $('#import-error').text('Provide a source before importing.').show(); return; }
            $("#saveJson").find('.btn-confirmation').fadeOut();
            $.ajax({
                url: "/transparency/card/" + id,
                method: "PUT",
                contentType: "application/json",
                dataType: "json",
                data: JSON.stringify(cardJson.data.filter(section => section.name !== "history")),
                headers: {"Authorization": "Bearer " + token},
                success: function (response) {
                    $('.menu').find('div').find('.light').removeClass('arrow');
                    $('.menu').find('div').find('.light').addClass('square');

                    ["overview", "use", "training", "evaluation", "performance", "safety"].forEach((sectionName, index) => {
                        let section = cardJson.data.filter(section => section.name !== "history").find(s => s.name === sectionName);
                        let hasValue = false;

                        if (section && section.value) {
                            for (let field of section.value) {
                                if (!isMissingFieldValue(field.value)) {
                                    hasValue = true;
                                    $('.menu').find('div').eq(index).find('.light').removeClass('square');
                                    $('.menu').find('div').eq(index).find('.light').addClass('arrow');
                                    break; // stop at first non-empty
                                }
                            }
                        }
                    });

                    if (sourceMode === 'url') {

                        $.ajax({
                            url: "/transparency/assistant/" + assistant + '/complete/' + id,
                            method: "POST",
                            contentType: "application/json",
                            dataType: "json",
                            headers: { "Authorization": "Bearer " + token},
                            data: JSON.stringify({
                                type: "url",
                                payload: sourcePayload
                            }),
                            success: function (response) {
                                recordOperation('import');
                                importing = true;
                                $('#flash-container .refinement-energy-message').remove();
                                $('#agent-info').text('Importing information from the source…').addClass('active');
                                syncDraftPanel();
                                $('#modal-autocomplete-screen').hide();
                                interval = setInterval(function () {checkLocked(interval);}, 300);
                            },
                            error: function (xhr, status, error) {
                                $('#modal-autocomplete-screen').hide();
                                error_handler(xhr, status, error);
                            }
                        });
                    } else {
                        $.ajax({
                            url: "/transparency/assistant/" + assistant + '/complete/' + id,
                            method: "POST",
                            headers: {
                                "Authorization": "Bearer " + token
                            },
                            data: JSON.stringify({
                                type: "html",
                                payload: sourcePayload
                            }),
                            dataType: "json",
                            contentType: "application/json",
                            success: function (response) {
                                recordOperation('import');
                                importing = true;
                                $('#flash-container .refinement-energy-message').remove();
                                $('#agent-info').text('Importing information from the source…').addClass('active');
                                syncDraftPanel();
                                $('#modal-autocomplete-screen').hide();
                                interval = setInterval(function () {checkLocked(interval);}, 300);
                                //alert(response)
                            },
                            error: function (xhr, status, error) {
                                $('#modal-autocomplete-screen').hide();
                                error_handler(xhr, status, error);
                            }
                        });
                    }
                },
                error: function (xhr, status, error) {
                    $('#modal-autocomplete-screen').hide();
                    error_handler(xhr, status, error);
                }
            });
        }
    });

    function showOperationFlash(kind, response = null, count = null) {
        const imported = kind === 'import' || kind === 'card-import';
        let text;
        if (imported) {
            const countText = kind === 'card-import' && Number.isInteger(count) ? ` (${count} ${count === 1 ? 'field' : 'fields'} filled)` : '';
            text = `The model card was imported${countText} using a deterministic tool. Information is transferred from the source without generating new facts. Formatting may differ from the source, or content may be split across multiple fields.`;
        } else if (kind === 'refine') {
            text = 'The model card was refined using an AI agent.';
        } else {
            text = 'Processing of the model card has finished.';
        }
        const energy = response?.energy_consumed;
        const emissions = response?.emissions;
        if (energy != null && emissions != null && Number.isFinite(Number(energy)) && Number.isFinite(Number(emissions))) {
            text += ` Energy consumed: <strong>${formatKWh(Number(energy))}</strong> with CO₂ emissions: <strong>${formatKg(Number(emissions))}</strong>. This is equivalent to <strong>${formatHours(Number(energy) / 0.02)}</strong> of fast phone charging.`;
        }
        const draftText = imported
            ? 'This imported model card is a draft: review the formatting and field placement, and set a version to publish it. Unpublished cards are still publicly accessible, just not searchable.'
            : kind === 'refine'
                ? "This refined model card is a draft: verify the agent's output and set a version to publish it. Unpublished cards are still publicly accessible, just not searchable."
                : 'This model card is a draft. Review the content and set a version to publish it.';
        showFlash(`${text} <span class="refinement-draft-status">${draftText}</span>`);
    }

    function render_emissions_flash(){
        const remembered = readOperation();
        // A direct card copy has no agent job. Never attach an old energy flash to it.
        if (remembered?.kind === 'card-import' && remembered.completed) {
            showOperationFlash('card-import', null, remembered.count);
            refinementStatusPending = false;
            syncDraftPanel();
            return;
        }
        refinementStatusPending = true;
        syncDraftPanel();
        const generation = renderGeneration;
        const current = () => generation === renderGeneration && !importing && !refining;
        setTimeout(() => {
            if (!current()) return;
            if (token) {
                $.ajax({
                    url: '/transparency/emissions/' + id + '/flash',
                    method: 'GET',
                    contentType: 'application/json',
                    dataType: 'json',
                    headers: {'Authorization': 'Bearer ' + token},
                    success: function (response) {
                        if (!current()) return;
                        const record = readOperation();
                        const kind = operationKind(response?.operation) || record?.kind || null;
                        const hasEnergy = response?.energy_consumed != null && response?.emissions != null &&
                            Number.isFinite(Number(response.energy_consumed)) && Number.isFinite(Number(response.emissions));
                        if (hasEnergy || record?.completed) {
                            if (kind === 'import' || kind === 'refine') recordOperation(kind, true);
                            showOperationFlash(kind, hasEnergy ? response : null);
                        }
                    },
                    error: function (xhr, status, error) {
                        if (!current()) return;
                        const record = readOperation();
                        if (record?.completed) showOperationFlash(record.kind);
                        else error_handler(xhr, status, error);
                    },
                    complete: function () {
                        if (generation !== renderGeneration) return;
                        refinementStatusPending = false;
                        syncDraftPanel();
                    }
                });
            } else {
                refinementStatusPending = false;
                syncDraftPanel();
            }
        }, 2000);
    }

    function showFlash(text) {
        const $container = $('#flash-container');
        // The final message is persistent because it also carries draft status.
        $container.find('.refinement-energy-message').remove();
        const $flash = $('<div>')
            .addClass('flash-message show refinement-energy-message')
            .css('padding-right', '10px')
            .html(text);
        $container.append($flash);
        syncDraftPanel();
    }



    // ignore text/html when pasting to a field
    $(document).on("paste", ".field-value[contenteditable='true']", function (e) {
        e.preventDefault();
        const text = (e.originalEvent || e).clipboardData.getData("text/plain");
        document.execCommand("insertText", false, text);
    });



    const header = $('.header');

    function updateHeaderHeight() {
        document.documentElement.style.setProperty(
            '--header-height',
            `${header.outerHeight()}px`
        );
    }

    updateHeaderHeight();
    new ResizeObserver(updateHeaderHeight).observe(header[0]);
});
