import {htmlToMarkdown, markdownToHtml, initMediumEditor, initTableControls} from "./medium_editor.js"
import {detectTrAICard, importFromTraiCard} from "./import_from_trai.js"

// The numbers correspond to ai_act_element in the supplied ModelCard schema.
// Question descriptions below are derived from those field descriptions.
const AI_ACT_QUESTIONS = [
    ["What is the model?", "Name, purpose, capabilities, creator, version, geographic markets and contact information."],
    ["What are the system components?", "Model task, software dependencies, hardware requirements and training methodology."],
    ["How was the model designed?", "Architecture, data flows, design decisions, input and output formats, trade-offs and dataset selection."],
    ["What are the training and evaluation data sources?", "Training and evaluation data sources, acquisition and governance, and evaluation datasets."],
    ["How are model risks managed?", "Threats, their consequences, risk evaluation, mitigation and residual risks."],
    ["How current and representative is the evaluation data?", "Quality, completeness and suitability of the evaluation set for the deployment environment."],
    ["How is human oversight implemented?", "Operator monitoring, intervention, qualifications, override and stop mechanisms."],
    ["How was performance validated?", "Evaluation metrics and results, test conditions, bias, robustness and stress testing."],
    ["How is the model secured?", "Data and model integrity, access controls, encryption and vulnerability management."],
    ["How are bias and performance monitored?", "Post-deployment monitoring, accuracy thresholds, group benchmarks, drift and bias responses."],
    ["What instructions are available to users?", "Use instructions, maintenance, logging obligations, incident contact and performance limitations."],
    ["How is the model reviewed after release?", "Monitoring frequency, review thresholds, incident reporting and feedback into risk management."],
    ["What interfaces and constraints apply?", "APIs, integration points, performance constraints and compatibility with earlier versions."],
    ["Which standards and specifications are used?", "Standards applied, their scope, common specifications and justified deviations."]
];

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
    // A field is rendered exactly once. Moving its DOM row between the views
    // preserves edits, active editors, comparison cells and the saved identity.
    const fieldRows = [];
    let activeView = 'summary';
    let detailIndex = 0;
    const fieldStates = new Set();
    let saving = false;
    let refining = false;
    let importing = false;
    let refinementStatusPending = false;
    let renderGeneration = 0;
    let pendingAction = null;
    let replayingAction = false;
    let comparedJson;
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
        const percent = Math.max(0, Math.min(100, Math.round(Number(jsonData.quality) * 100) || 0));
        $("#details-info").text(jsonData.quality != null && Number.isFinite(percent) ? `(${Math.max(0, Math.min(100, percent))}% Information)` : "");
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
        const aiact = Number(jsonData.aiact);
        // Show an upper bound without understating it through rounding.
        const aiactPercent = Math.ceil(Number((Math.max(0, Math.min(1, aiact)) * 100).toFixed(10)));
        $('#aiact-info').text(jsonData.aiact != null && jsonData.aiact !== '' && Number.isFinite(aiact)
            ? `(≤${aiactPercent}% AI Act)` : '');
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
        geographic_markets: "fa-earth-europe",
        incident_handler: "fa-headset",
        design: "fa-sitemap",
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
        interfaces: "fa-plug",
        maintenance: "fa-wrench",
        trade_offs: "fa-scale-balanced",
        // Training and evaluation
        datasets: "fa-database",
        sources: "fa-link",
        properties: "fa-chart-pie",
        bias_mitigation: "fa-scale-unbalanced",
        integrity: "fa-shield-halved",
        compatibility: "fa-code-compare",
        motivation: "fa-lightbulb",
        preprocessing: "fa-gears",
        standards: "fa-clipboard-check",
        update: "fa-rotate",
        // Performance
        analysis: "fa-chart-line",
        metrics: "fa-chart-simple",
        thresholds: "fa-gauge-high",
        environt: "fa-flask",
        robustness: "fa-shield",
        limitations: "fa-circle-exclamation",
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
        monitoring: "fa-chart-line",
        data_collection: "fa-database",
        review: "fa-clipboard-check",
        human_oversight: "fa-eye",
    });

    function getFieldIcon(fieldName) {
        const key = String(fieldName ?? "").trim().toLowerCase().replace(/\s+/g, "_");
        if (!Object.prototype.hasOwnProperty.call(FIELD_ICONS, key)) return '<i class="fa-solid fa-circle-info" aria-hidden="true"></i>';
        return `<i class="fa-solid ${FIELD_ICONS[key]}" aria-hidden="true"></i>`;
    }

    function formatFieldName(name) {
        const text = name.replace(/_/g, " ");
        return text.charAt(0).toUpperCase() + text.slice(1);
    }

    function error_message(message) {
        console.log(message);
        $('#popup-error-screen').css('display' , 'flex');
        if(message) $('#error-message').text(message);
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
        if (activeView !== 'details') return;
        detailIndex = $(this).index();
        showView('details');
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

    const detectServiceCard = value => detectTrAICard(value, id);

    let importMode = 'url';
    const $importDialog = $('#modal-autocomplete-screen');
    function syncImportSource() {
        const local = importMode === 'url' ? detectServiceCard($('#card-url').val()) : null;
        const $hint = $('#import-source-hint');
        $hint.prop('hidden', !local).text(!local ? '' : !local.valid
            ? local.error
            : 'Transparent AI card detected. Import from this card without AI refinement. Existing saved values may be replaced.');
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
    async function importServiceCard() {
        if (importMode !== 'url' || importing || saving || refining || !ownsCard()) return;
        if (hasUnsaved()) {
            $('#import-error').text('Save or cancel your edits before importing.').show();
            return;
        }
        const local = detectServiceCard($('#card-url').val());
        if (!local?.valid) {
            $('#import-error').text(local?.error || 'Provide a valid TrAI model card URL.').show();
            return;
        }
        importing = true;
        syncImportSource();
        $('#import-error').hide().empty();
        $('#agent-info').text('Importing information from a Transparent AI card…').addClass('active');
        syncDraftPanel();
        try {
            await importFromTraiCard($('#card-url').val(), id, token);
            recordOperation('card-import', true, id);
            $('#modal-autocomplete-screen').hide();
            showOperationFlash('card-import');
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
        $('#technical-view, #simple-view, #aicard-view').removeClass('active');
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

    function restoreDetailRows() {
        // append moves the original node; it neither clones nor destroys editors.
        for (const entry of fieldRows) {
            entry.$home.append(entry.$row);
            entry.$row.find('.field-origin').prop('hidden', true);
        }
        new Set(fieldRows.map(entry => entry.$home[0])).forEach(section => orderFields($(section)));
    }

    function updateFieldOrigins($section) {
        const $rows = $section.children('.field');
        const counts = new Map();
        const keyOf = row => String(row.getAttribute('data-name') || '').trim().toLowerCase();
        $rows.each(function () {
            const key = keyOf(this);
            counts.set(key, (counts.get(key) || 0) + 1);
        });
        $rows.each(function () {
            $(this).find('.field-origin').prop('hidden', counts.get(keyOf(this)) < 2);
        });
    }

    function showView(view) {
        activeView = view;
        restoreDetailRows();
        if (view === 'history') { showHistory(); return; }
        hideHistory();
        $('#simple-view, #aicard-view, #technical-view').removeClass('active');
        $(view === 'details' ? '#technical-view' : view === 'aiact' ? '#aicard-view' : '#simple-view').addClass('active');
        $('#summary-heading').prop('hidden', view === 'details').text(view === 'aiact' ? 'EU FOCUS' : 'SUMMARY');
        $menu.toggleClass('active', view === 'details');
        $('.contents').toggleClass('simple', view !== 'details');
        $('.nacc > li').removeClass('active');
        if (view === 'details') {
            const $sections = $('.nacc > li.detail-section');
            detailIndex = Math.max(0, Math.min(detailIndex, $sections.length - 1));
            $sections.eq(detailIndex).addClass('active');
            $menu.children('div').removeClass('active').eq(detailIndex).addClass('active');
        } else if (view === 'summary') {
            const $summary = $('#simpleSection .summary-fields');
            for (const entry of fieldRows) {
                if (entry.source.is_simple === true) $summary.append(entry.$row);
            }
            $summary.children('.no-view-fields').prop('hidden', $summary.children('.field').length > 0);
            updateFieldOrigins($summary);
            orderFields($summary);
            $('#simpleSection').addClass('active');
        } else {
            for (const entry of fieldRows) {
                const group = Number(entry.source.ai_act_element);
                if (Number.isInteger(group) && group !== 0) {
                    const $group = $('#aiActSection section[data-ai-element]').filter((_, el) => Number(el.dataset.aiElement) === group);
                    if ($group.length) {
                        $group.append(entry.$row);
                    }
                }
            }
            $('#aiActSection section[data-ai-element]').each(function () {
                const $section = $(this);
                $section.children('.no-view-fields').prop('hidden', $section.children('.field').length > 0);
                updateFieldOrigins($section);
                orderFields($section);
            });
            $('#aiActSection').addClass('active');
        }
        $(window).trigger('resize');
    }

    $('#simple-view').on('click', () => showView('summary'));
    $('#aicard-view').on('click', () => showView('aiact'));
    $('#technical-view').on('click', () => showView('details'));
    $('#history-view').on('click', () => showView('history'));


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
    function renderSection(section, index, comparedJson, is_logged_in){
        let baseSection = comparedJson?.data?.find(item => item.name === section.name);
        let sectionTitle = section.name.replace(/_/g, " ").toUpperCase();
        let $section = $("<section>");
        $section.append($("<h2>").text(sectionTitle));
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
            const $labelText = $('<span class="field-label-text">').append(
                $fieldName,
                $('<small class="field-origin" hidden>').text(' (' + formatFieldName(section.name) + ')')
            );
            $fieldInfo = $("<span>").addClass("field-info").append($fieldInfo, $labelText);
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
                $(document).on("click.cardFieldOptions", function(e) {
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
                const $select = $('<select>').attr('id', `${section.name}-${field.name}-unit-selector`).addClass('unit-selector');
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
            if (!isMissingFieldValue(field.value)) {
                $('.menu').find('div').eq(index).find('.light').removeClass('square');
                $('.menu').find('div').eq(index).find('.light').addClass('arrow');
            }
            $field.append($fieldInfo).append($fieldValue);
            // hide or show params
            const fieldName = String(field.name).trim().toLowerCase();
            if(fieldName === 'parameters'){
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
                            $field.slideDown(400, function(){$(window).trigger('resize')});
                        }
                        else{
                            $field.slideUp();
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
            fieldRows.push({$row: $field, $home: $section, source: sourceField, sectionName: section.name});
            if (is_logged_in) {
                registerField($field, $fieldValue, sourceField, field, section.name);
                classifyLongField($field, sourceField.value, baseField?.value);
            }
        });
        orderFields($section);
        if (is_logged_in){
            function positionUnitSelectors() {
                const $rows = $(fieldRows.filter(entry => entry.$home[0] === $section[0]).map(entry => entry.$row[0]));
                $rows.find('.unit-selector').each(function () {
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
            $(window).on('resize.cardFields', positionUnitSelectors);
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
                get("/transparency/card/" + encodeURIComponent(id)),
                compareto ? optional("/transparency/card/" + encodeURIComponent(compareto)) : null
            ]);
            if (generation !== renderGeneration || hasUnsaved()) return;
            [cardJson, comparedJson] = loaded;
            if (!Array.isArray(cardJson?.data)) throw new Error('Invalid model card response.');
            if (comparedJson && !Array.isArray(comparedJson.data)) comparedJson = null;
            if (compareto && !comparedJson) error_message("Could not load the compared version.");
            fieldStates.forEach(state => { releaseFieldToolbar(state); state.observer?.disconnect(); });
            fieldStates.clear();
            fieldRows.length = 0;
            $(window).off('resize.cardFields');
            $(document).off('click.cardFieldOptions');
            const owner = ownsCard();
            if (owner) { $('#reportCard').hide(); $('#deleteCard, #import-btn').show(); }
            // Defer the standalone draft warning until job/energy status is known.
            refinementStatusPending = !!(token && pollRefinement);
            updateHeader(cardJson);
            const $ul = $(".nacc").empty();
            $('#loading').hide();
            $('.menu .light').removeClass('arrow').addClass('square');
            cardJson.data.filter(section => section.name !== 'history' && Array.isArray(section.value)).forEach((section, index) => {
                $ul.append($("<li class='detail-section'>").append($("<div>").append(renderSection(section, index, comparedJson, owner))));
            });
            renderDerivedViews();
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
            showView(activeView);
            updateDirtyUI();
            if (token && pollRefinement) _renderWhileRefine();
        } catch (error) {
            $('#loading').hide();
            error_message(error?.responseJSON?.error || error?.message || "Could not load the model card.");
        }
    }

    function renderDerivedViews() {
        const $summary = $('<section class="summary-fields">')
            .append($('<p class="no-view-fields">').text('No summary fields in the schema.'));
        $(".nacc").append($('<li id="simpleSection">').append($('<div>').append($summary)));

        const $eu = $('<div class="ai-act-fields">');
        const $disclaimer = $('<p class="ai-act-source">').text(
            'Technical information related to the elements of AI Act Annex IV. Compliance with the legislation requires properly filling and checking this information, and performing follow-up steps, as described '
        ).append(
            $('<a>', {href: 'https://www.regulation-ai.eu/en/technical-documentation/#eu-declaration-of-conformity-art-47', target: '_blank', rel: 'noopener noreferrer'}).text('here'),
            document.createTextNode('. This service and its users assume no responsibility for information correctness or completeness, and no responsibility for availability or immutability. This page is provided in an assistive capacity, at most indicating an upper bound to the information filled, for example to understand how far away certain systems are from AI Act compliance.')
        );
        $eu.append($disclaimer);
        const groups = new Map(AI_ACT_QUESTIONS.map((question, i) => [i + 1, question]));
        // Future schema additions remain visible rather than silently disappearing.
        fieldRows.forEach(({source}) => {
            const group = Number(source.ai_act_element);
            if (Number.isInteger(group) && group !== 0 && !groups.has(group))
                groups.set(group, ['Additional documentation', 'Fields classified by the model card schema.']);
        });
        for (const [group, question] of groups) {
            const $questionHeading = $('<div class="ai-act-question-heading">').append(
                $('<h2>').text(group + '. ' + question[0]),
                $('<p class="ai-act-question-description">').text(question[1])
            );
            $eu.append($('<section class="ai-act-question">').attr('data-ai-element', group)
                .append($questionHeading, $('<p class="no-view-fields">').text('No fields mapped to this question.')));
        }
        $(".nacc").append($('<li id="aiActSection">').append($eu));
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
            $('.contents .nacc > li.detail-section').each(function () {
                const $section = $(this);
                const section = normalize($section.find('h2').first().text());
                const fields = new Map();
                pending.set(section, fields);
                $section.find('.field').each(function () {
                    const $field = $(this);
                    const field = normalize($field.attr('data-name'));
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
                        // Rows may currently belong to Summary or EU Focus.
                        new Set(fieldRows.map(entry => entry.$row.parent()[0])).forEach(parent => orderFields($(parent)));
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

    const entry = fieldRows.find(item => item.$row[0] === $(this).closest('.field')[0]);
    if (!entry || saving || importing || refining) return;
    const field_value_el = entry.$row.find('.field-value:not(.comparison)').first();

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
    function registerField($row, $controls, source, draft, sectionName) {
        const state = {$row, $controls, source, draft, sectionName, editing: false};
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

    function writeField(state, raw) {
        const {$controls, draft} = state;
        const value = String(raw ?? '');
        draft.value = value;
        if (draft.type.startsWith('list:')) $controls.find('input').val(value);
        else if (draft.type === 'date') $controls.first().val(value);
        else if (draft.type.startsWith('unit')) {
            const config = JSON.parse(draft.type.replace('unit:', ''));
            const match = value.match(/^(\d+)(.*)$/) || [];
            const unit = match[2] || config.symbol[0];
            $controls.first().empty().append(document.createTextNode(match[1] || (isMissingFieldValue(value) ? '' : '0')), $('<span class="unit" contenteditable="false">').css('position','absolute').text(unit));
            $controls.filter('select').val(unit);
        } else $controls.first().html(markdownToHtml(value));
    }

    function resetField(state, refresh = true) {
        setEditing(state, false);
        writeField(state, state.source.value);
        state.baseline = readField(state);
        state.$error.prop('hidden', true).empty();
        syncMissingDisplay(state);
        updateFieldComparison(state);
        if (refresh) updateDirtyUI();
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
        for (const state of fieldStates) { syncFieldActions(state); if (!saving) updateFieldComparison(state); }
        const count = dirtyFields().length;
        $('#save-all-label').text(`Save all (${count} ${count === 1 ? 'field' : 'fields'})`);
        $('#saveJson').attr({'data-dirty-count': count, 'aria-label': $('#save-all-label').text(), title: $('#save-all-label').text()}).toggle(count > 0).prop('disabled', saving);
    }

    function updateFieldComparison(state) {
        const compared = comparedJson;
        const base = compared?.data?.find(section => section.name === state.sectionName)?.value?.find(field => field.name === state.source.name);
        const value = isDirty(state) ? readField(state) : state.source.value;
        if (state.lastComparisonValue === value) return;
        state.lastComparisonValue = value;
        state.$row.children('.comparison').remove();
        if (base && base.value !== value) {
            state.$row.append($('<span class="field-name comparison">').text(`${compared.message || compared.title || 'Compared version'}${compared.creator ? ' by ' + compared.creator : ''}`),
                $('<span class="field-value comparison">').html(displayFieldHtml(base.value)));
        }
        classifyLongField(state.$row, value, base?.value);
    }

    function updateMenuStatus() {
        $('.menu .light').removeClass('arrow').addClass('square');
        cardJson.data.filter(section => section.name !== 'history' && Array.isArray(section.value)).forEach((section, index) => {
            if (section.value.some(field => !isMissingFieldValue(field.value))) {
                $('.menu > div').eq(index).find('.light').removeClass('square').addClass('arrow');
            }
        });
    }

    async function saveFields(states) {
        if (saving || refining || importing || !ownsCard()) return false;
        const changes = [...new Set(states)].filter(isDirty).map(state => ({state, value: readField(state)}));
        if (!changes.length) { states.forEach(state => setEditing(state, false)); updateDirtyUI(); return true; }
        const changed = new Set(changes.map(item => item.state));
        const open = [...fieldStates].filter(state => state.editing);
        const unsavedOthers = new Set(open.filter(state => !changed.has(state) && isDirty(state)));
        const payload = JSON.parse(JSON.stringify(cardJson.data.filter(section => section.name !== 'history')));
        saving = true;
        open.forEach(state => setEditing(state, false));
        $('.field-actions button, #saveJson, #unsaved-save, #unsaved-discard, #unsaved-cancel').prop('disabled', true);
        let succeeded = false;
        try {
            for (const {state, value} of changes) {
                const field = payload.find(section => section.name === state.sectionName)?.value.find(field => field.name === state.source.name);
                if (!field) throw new Error('Field no longer exists in the saved card.');
                field.value = value;
            }
            // One canonical payload for edits made in any view.
            const response = await $.ajax({url: `/transparency/card/${encodeURIComponent(id)}`, method: 'PUT', contentType: 'application/json',
                headers: {Authorization: 'Bearer ' + token}, data: JSON.stringify(payload)});
            const savedData = Array.isArray(response?.data) ? response.data : payload;
            for (const state of fieldStates) {
                const saved = savedData.find(section => section.name === state.sectionName)?.value?.find(field => field.name === state.source.name);
                if (!saved) continue;
                state.source.value = saved.value;
                if (!unsavedOthers.has(state)) {
                    // Honor the server's normalized/validated value, not just the submitted string.
                    writeField(state, saved.value);
                    state.baseline = readField(state);
                }
                syncMissingDisplay(state);
                state.lastComparisonValue = undefined;
                if (changed.has(state)) state.$error.prop('hidden', true).empty();
                const base = comparedJson?.data?.find(section => section.name === state.sectionName)?.value?.find(field => field.name === state.source.name);
                classifyLongField(state.$row, unsavedOthers.has(state) ? readField(state) : saved.value, base?.value);
            }
            if (response && typeof response === 'object') {
                for (const key of ['title','message','description','creator','quality','aiact','energy','history'])
                    if (response[key] !== undefined) cardJson[key] = response[key];
                updateHeader(cardJson);
            }
            updateMenuStatus();
            succeeded = true;
        } catch (error) {
            const message = error?.responseJSON?.error || error?.message || 'Could not save changes. Your edits have been retained.';
            changes.forEach(({state}) => state.$error.text(message).prop('hidden', false));
            if ($('#unsaved-screen').is(':visible')) $('#unsaved-error').text(message).prop('hidden', false);
            else error_message(message);
        } finally {
            saving = false;
            open.filter(state => !succeeded || !changed.has(state)).forEach(state => setEditing(state, true));
            new Set(fieldRows.map(entry => entry.$row.parent()[0])).forEach(section => orderFields($(section)));
            $('.field-actions button, #saveJson, #unsaved-save, #unsaved-discard, #unsaved-cancel').prop('disabled', false);
            updateDirtyUI();
        }
        return succeeded;
    }

    $('#saveJson').on('click', () => saveFields(dirtyFields()));

    function openUnsaved(action) {
        pendingAction = action;
        $('#unsaved-message').text('Save your edits, discard them and continue, or keep editing.');
        $('#unsaved-error').prop('hidden', true).empty();
        $('#unsaved-screen').css('display', 'flex');
        $('#unsaved-cancel').trigger('focus');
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
        [...fieldStates].filter(state => state.editing).forEach(state => resetField(state, false));
        updateDirtyUI();
        continueAction();
    });
    $('#unsaved-save').on('click', async () => {
        if (!saving && await saveFields(dirtyFields())) continueAction();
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
        const target = e.target.closest?.('a[href], #account-btn, #cardClone, #modal-refine-screen .card-button');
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
        if (saving || refining || importing) return;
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
        if (deleting || this.disabled || saving || refining || importing) return;
        if (hasUnsaved()) { $('#delete-history-status').text('Save or cancel your edits before deleting.'); return; }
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
            if (hasUnsaved()) { $('#import-error').text('Save or cancel your edits before importing.').show(); return; }
            importing = true;
            syncDraftPanel();
            $.ajax({
                url: "/transparency/assistant/" + assistant + '/complete/' + id,
                method: "POST",
                contentType: "application/json",
                dataType: "json",
                headers: {Authorization: "Bearer " + token},
                data: JSON.stringify({type: sourceMode === 'url' ? 'url' : 'html', payload: sourcePayload}),
                success: function () {
                    recordOperation('import');
                    $('#flash-container .refinement-energy-message').remove();
                    $('#agent-info').text('Importing information from the source…').addClass('active');
                    syncDraftPanel();
                    $('#modal-autocomplete-screen').hide();
                    interval = setInterval(function () { checkLocked(interval); }, 300);
                },
                error: function (xhr, status, error) {
                    importing = false;
                    syncDraftPanel();
                    $('#import-error').text(xhr.responseJSON?.error || error || 'Import failed.').show();
                }
            });
        }
    });

    function showOperationFlash(kind, response = null, count = null) {
        const imported = kind === 'import' || kind === 'card-import';
        let text;
        if (imported) {
            const countText = '';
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
