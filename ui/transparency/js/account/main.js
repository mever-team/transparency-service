$(function () {
    let chartInstance = null;
    let snapshot = null;
    let busy = false, confirming = false, fetchGeneration = 0;
    let confirmedIds = [];
    let confirmationFocus = null;
    const mutationButtons = '.pending-btn,.delete-btn,.card-delete-btn,.unpublish-btn,.resolve-btn,#delete-all-drafts';
    const auth = () => ({Authorization: 'Bearer ' + token});
    const getAccount = () => $.ajax({url:'/transparency/users', dataType:'json', headers:auth()});
    const cardUrl = id => '/transparency/card/' + encodeURIComponent(id);
    const sameId = (a,b) => String(a) === String(b);
    const ownCards = data => Array.isArray(data?.cards) ? data.cards : [];
    // The account list is a candidate list only, including for administrators.
    // Unknown ownership is never sufficient to authorize a DELETE.
    const currentUsername = () => typeof loggedUser === 'string' ? loggedUser : '';
    const isOwnDraft = card => card.id != null && card.id !== '' && !card.desc && !card.working &&
        (card.creator == null || (currentUsername() !== '' && card.creator === currentUsername()));
    const eligibleDrafts = data => [...new Map(ownCards(data).filter(isOwnDraft).map(card => [String(card.id),card])).values()];
    // Verify each confirmed ID individually, immediately before deleting it.
    // The full-card response exposes creator, description and overview/version.
    // The existing model-card code treats an empty job object and empty lock
    // string as idle. Fail closed if a response is missing or unexpected.
    async function verifyDraft(id, owner) {
        if (!owner || currentUsername() !== owner) return false;
        const latest = await getAccount();
        if (!eligibleDrafts(latest).some(card => sameId(card.id, id))) return false;
        const detail = await $.ajax({url:cardUrl(id), dataType:'json', headers:auth()});
        if (detail?.creator !== owner || !Array.isArray(detail.data)) return false;
        if (detail.id != null && !sameId(detail.id, id)) return false;
        if (detail.description || detail.working) return false;
        const sections = detail.data.filter(section => section.name === 'overview');
        if (sections.length !== 1 || !Array.isArray(sections[0].value)) return false;
        const versions = sections[0].value.filter(field => field.name === 'version');
        if (versions.length !== 1 || versions[0].value !== '') return false;
        const job = await $.ajax({url:'/transparency/job/'+encodeURIComponent(id), dataType:'json', headers:auth()});
        if (!job || typeof job !== 'object' || Array.isArray(job) || Object.keys(job).length !== 0) return false;
        const lock = await $.ajax({url:cardUrl(id)+'/locked', dataType:'json', headers:auth()});
        return lock === '' && currentUsername() === owner;
    }
    function feedback(message, error = false) {
        $('#account-feedback').text(message).toggleClass('is-error',error).prop('hidden',!message);
    }
    function errorText(error, fallback) { return error?.responseJSON?.error || fallback; }
    function setBusy(value) {
        busy = value;
        $(mutationButtons).prop('disabled', value);
        $('#delete-all-drafts').prop('disabled', value);
    }
    function button(label, glyph, classes, attributes = {}) {
        return $('<button>', {type:'button', class:'account-button button ' + classes, ...attributes})
            .append($('<i>', {class:'fa-solid ' + glyph, 'aria-hidden':'true'}), document.createTextNode(' ' + label));
    }
    function renderUser(user, pending) {
        const $main = $('<div class="account-row-main">').append($('<span class="username">').text(user.username),
            $('<span class="account-muted">').text(user.email || 'no contact info'));
        const $actions = $('<div class="account-row-actions">');
        if (pending) $actions.append(button('Accept','fa-key','pending-btn success',{'data-username':user.username}));
        else $actions.append($('<span class="registered-label">').text('Registered'));
        $actions.append(button(pending ? 'Reject' : 'Delete',pending ? 'fa-xmark' : 'fa-trash','delete-btn error',{'data-username':user.username}));
        return $('<div class="user account-row">').attr('data-row-key',(pending?'pending:':'user:')+user.username).append($main,$actions);
    }
    function renderCard(card, index, reported = false) {
        const $main = $('<div class="account-row-main">');
        if (!reported) $main.append($('<span class="counter">').text((index+1)+'.'));
        $main.append($('<span class="username">').append($('<a>', {href:'/transparency/model_card.html?id='+encodeURIComponent(card.id)}).text(card.name)));
        if (card.working) $main.append($('<span class="account-muted">').text('An agent is working on this'));
        const $actions = $('<div class="account-row-actions">');
        const attrs = {'data-card':card.id};
        if (card.report_count) $actions.append(button(card.report_count+' reports','fa-flag','show-reports-btn error',{...attrs,'data-cardname':[card.name,card.desc].filter(Boolean).join(' ')}));
        if (typeof loggedUserIsAdmin !== 'undefined' && loggedUserIsAdmin && card.report_count) $actions.append(button('Close reports','fa-check','resolve-btn success',attrs));
        if (!card.desc) $actions.append($('<span class="placeholder">').text('DRAFT'));
        if (card.desc && !card.working) $actions.append(button('Unpublish: '+card.desc,'fa-undo','unpublish-btn warning',attrs));
        if (!card.working) $actions.append(button('Delete','fa-trash','card-delete-btn error',attrs));
        return $('<div class="card account-row">').attr({'data-card':card.id,'data-row-key':(reported?'reported:':'card:')+card.id}).append($main,$actions);
    }
    function preserveScroll(render) {
        const x = window.scrollX, y = window.scrollY;
        // Anchor to the first surviving visible row, rather than a removed row.
        const anchors = [...document.querySelectorAll('.account-row[data-row-key]')]
            .filter(el => el.getBoundingClientRect().bottom > 0 && el.getBoundingClientRect().top < window.innerHeight)
            .map(el => ({key:el.dataset.rowKey, top:el.getBoundingClientRect().top}));
        render();
        const rows = new Map([...document.querySelectorAll('.account-row[data-row-key]')].map(el => [el.dataset.rowKey,el]));
        const anchor = anchors.find(a=>rows.has(a.key));
        const nextY = anchor ? window.scrollY + rows.get(anchor.key).getBoundingClientRect().top-anchor.top : y;
        window.scrollTo({left:x, top:Math.max(0,nextY),behavior:'instant'});
    }
    function revealAccountActions() {
        // The account request has succeeded with the session token. Do not rely
        // on bearer.js knowing the new header structure or removing .hidden.
        if (typeof token === 'undefined' || !token) return;
        $('#password-open-btn').removeClass('hidden').prop('hidden', false).css('display', '');
        if (window.self === window.top) $('#logout-btn').removeClass('hidden').prop('hidden', false).css('display', '');
        else $('#logout-btn').prop('hidden', true);
    }
    function update_resources(response) {
        snapshot = response;
        revealAccountActions();
        preserveScroll(() => {
            const pending = Array.isArray(response.pending) ? response.pending : [];
            const users = Array.isArray(response.users) ? response.users : [];
            const $pending = $('#pending-users').empty().toggle(!!pending.length);
            if (pending.length) $pending.append($('<h2>').text('Pending approval (did not register via email)'));
            pending.forEach(u => $pending.append(renderUser(u,true)));
            const $registered = $('#registered-users').empty().toggle(!!users.length);
            if (users.length) $registered.append($('<h2>').text(users.length>1?'Registered users':'Your account'));
            users.forEach(u => $registered.append(renderUser(u,false)));
            const $cards = $('#cards').empty().show();
            const count = eligibleDrafts(response).length;
            const $bulk = button('Delete all drafts ('+count+')','fa-trash','error',{id:'delete-all-drafts','aria-haspopup':'dialog','aria-controls':'delete-drafts-screen'})
                .removeClass('button').prop('disabled',busy).on('click',openDraftDialog);
            $cards.append($('<div class="account-section-heading">').append($('<h2>').text('Your cards at a glance'),$bulk));
            if (!ownCards(response).length) $cards.append($('<p class="account-muted">').text('No model cards yet.'));
            ownCards(response).forEach((card,i) => $cards.append(renderCard(card,i)));
            const reported = Array.isArray(response.reported) ? response.reported : [];
            const $reported = $('#reported').empty().toggle(!!reported.length);
            if (reported.length) $reported.append($('<h2>').text('Reported cards from other users'));
            reported.forEach((card,i) => $reported.append(renderCard(card,i,true)));
        const $resources = $("#resources");
        if (response.resources) {
            $resources.show();
            const r = response.resources;
            const labels = r.cpu.map((_, i) => i);
            if (chartInstance) {
                chartInstance.data.labels = labels;
                chartInstance.data.datasets[0].data = r.cpu;
                chartInstance.data.datasets[1].data = r.ram;
                chartInstance.data.datasets[2].data = r.disk;
                chartInstance.update();
            } else {
                if (!document.getElementById("metrics-chart")) $resources.append('<canvas id="metrics-chart" style="max-height: 300px;"></canvas>');
                chartInstance = new Chart(document.getElementById('metrics-chart'), {
                    type: 'line',
                    data: {
                        labels: labels,
                        datasets: [
                            {
                                label: 'CPU %',
                                data: r.cpu,
                                borderColor: 'firebrick',
                                backgroundColor: 'rgba(255, 99, 132, 0.1)',
                                fill: true,
                                tension: 0.3
                            },
                            {
                                label: 'RAM %',
                                data: r.ram,
                                borderColor: 'royalblue',
                                backgroundColor: 'rgba(65, 105, 225, 0.1)',
                                fill: true,
                                tension: 0.3
                            },
                            {
                                label: 'Disk %',
                                data: r.disk,
                                borderColor: 'orange',
                                backgroundColor: 'rgba(255, 165, 0, 0.1)',
                                fill: true,
                                tension: 0.3
                            }
                        ]
                    },
                    options: {
                        animation: false,
                        plugins: { title: { display: true, text: 'System resources (worst value per minute of uptime, total RAM: ' + r.ram_total_gb + ' GB)' } },
                        scales: { y: { min: 0, max: 100 } }
                    }
                });
            }
        } else {
            $resources.hide();
            if (chartInstance) {
                chartInstance.destroy();
                chartInstance = null;
            }
        }


            $('.is-admin').show();
            $('#loading').hide();
            setBusy(busy);
        });
    }
    async function fetchData() {
        if (busy || confirming) return;
        const generation = ++fetchGeneration;
        try {
            const data = await getAccount();
            if (generation === fetchGeneration && !busy && !confirming) update_resources(data);
        } catch (error) {
            if (generation === fetchGeneration && !busy && !confirming) {
                $('#loading').hide(); feedback(errorText(error,'Could not load account data.'),true);
            }
        }
    }
    async function runMutation(action, successMessage, fallback, patch) {
        if (busy || confirming) return;
        ++fetchGeneration;
        setBusy(true);
        try {
            await action();
            // Apply the successful change locally as well, so a failed refresh
            // does not bring back a deleted item or a previous version label.
            if (snapshot && patch) patch(snapshot);
            feedback(successMessage);
            try { update_resources(await getAccount()); }
            catch { if (snapshot) update_resources(snapshot); feedback(successMessage+' Could not refresh the account list.',true); }
        } catch (error) { feedback(errorText(error,fallback),true); }
        finally { setBusy(false); }
    }
    function removeCard(data,id) {
        for (const key of ['cards','reported']) if (Array.isArray(data[key])) data[key]=data[key].filter(card=>!sameId(card.id,id));
    }
    function updateCard(data,id,patch) {
        for (const key of ['cards','reported']) if (Array.isArray(data[key])) data[key].forEach(card=>{if(sameId(card.id,id)) Object.assign(card,patch);});
    }
    const deleteCard = id => $.ajax({url:cardUrl(id),method:'DELETE',headers:auth()});
    $('#logout-btn,#password-open-btn').on('keydown', function(e) { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); $(this).trigger('click'); } });
    $('#logout-btn').click(() => { token = ''; document.cookie = 'access_token=; path=/; max-age=0;'; window.location.href = 'index.html'; });
    $('#loading').show();
    fetchData();
    setInterval(fetchData,60000);
    $(document).on('click','.pending-btn',function(){
        const username = this.dataset.username;
        runMutation(()=>$.ajax({url:'/transparency/users/'+encodeURIComponent(username)+'/accept',method:'POST',headers:auth()}),'User accepted.','Failed to accept user',data=>{
            const user = (data.pending||[]).find(u=>u.username===username);
            data.pending=(data.pending||[]).filter(u=>u.username!==username);
            if(user) data.users=[...(data.users||[]),user];
        });
    });
    $(document).on('click','.delete-btn',async function(){
        if(busy||confirming)return;
        const username=this.dataset.username;
        const self=username===String(loggedUser);
        if(!confirm(self?'Delete your account? This will remove all your data, including created model cards, and cannot be undone.':`Remove user "${username}"? This will remove all their data, including model cards, and cannot be undone.`))return;
        const action=()=>$.ajax({url:'/transparency/users/'+encodeURIComponent(username),method:'DELETE',headers:auth()});
        if(self){
            ++fetchGeneration;setBusy(true);
            try{await action();token='';document.cookie='access_token=; path=/; max-age=0;';window.location.href='index.html';}
            catch(error){feedback(errorText(error,'Failed to delete user'),true);setBusy(false);}
        }else runMutation(action,'User removed.','Failed to delete user',data=>{for(const key of ['users','pending'])if(Array.isArray(data[key]))data[key]=data[key].filter(u=>u.username!==username);});
    });
    $(document).on('click','.card-delete-btn',function(){
        const id=this.dataset.card;
        runMutation(()=>deleteCard(id),'Card deleted.','Failed to delete card',data=>removeCard(data,id));
    });
    $(document).on('click','.unpublish-btn',function(){
        const id=this.dataset.card;
        runMutation(()=>$.ajax({url:cardUrl(id)+'/overview/version',method:'PUT',contentType:'application/json',data:JSON.stringify({value:'',message:'Unpublished'}),headers:auth()}),'Card unpublished.','Failed to unpublish card',data=>updateCard(data,id,{desc:''}));
    });
    $(document).on('click','.resolve-btn',function(){
        const id=this.dataset.card;
        runMutation(()=>$.ajax({url:'/transparency/reports/'+encodeURIComponent(id),method:'DELETE',headers:auth()}),'Reports closed.','Failed to resolve card reports',data=>{updateCard(data,id,{report_count:0});if(Array.isArray(data.reported))data.reported=data.reported.filter(card=>!sameId(card.id,id));});
    });
    $(document).on('click','.show-reports-btn',async function(){
        const id=this.dataset.card, name=this.dataset.cardname;
        try{
            const reports=await $.ajax({url:'/transparency/reports/'+encodeURIComponent(id),dataType:'json',headers:auth()});
            $('#report-card-name').text(name);
            const $list=$('#report-list').empty();
            reports.forEach(r=>$list.append($('<div class="report-entry">').text(r)));
            $('#report-modal-screen').css('display','flex');
        }catch(error){feedback(errorText(error,'Failed to obtain a list of reports'),true);}
    });
    const $draftDialog=$('#delete-drafts-screen');
    function closeDraftDialog(){
        if(busy)return;
        confirming=false;confirmedIds=[];$draftDialog.removeClass('is-open').prop('hidden',true).attr('aria-hidden','true');
        if(confirmationFocus?.isConnected) confirmationFocus.focus({preventScroll:true});
        confirmationFocus=null;
    }
    function openDraftDialog(e) {
        e.preventDefault(); e.stopPropagation();
        if(busy||confirming)return;
        confirmedIds=currentUsername() ? eligibleDrafts(snapshot).map(card=>String(card.id)) : [];
        confirming=true;++fetchGeneration;confirmationFocus=this;
        $('#delete-drafts-description').text(confirmedIds.length
            ? `Delete ${confirmedIds.length} draft${confirmedIds.length===1?'':'s'}?`
            : 'There are no drafts that are not being worked on by an agent.');
        $('#delete-drafts-progress').empty().prop('hidden',true);
        $('#confirm-delete-drafts').prop('disabled',!confirmedIds.length);
        $('#cancel-delete-drafts').html('<i class="fa-solid fa-xmark" aria-hidden="true"></i> Cancel');
        $draftDialog.prop('hidden',false).attr('aria-hidden','false').addClass('is-open');
        document.getElementById('cancel-delete-drafts').focus({preventScroll:true});
    }
    $('#cancel-delete-drafts').on('click',function(e){e.stopPropagation();closeDraftDialog();});
    $draftDialog.on('click',function(e){e.stopPropagation();if(e.target===this)closeDraftDialog();});
    $(document).on('keydown',function(e){
        if(!confirming)return;
        if(e.key==='Escape'){e.preventDefault();closeDraftDialog();}
        if(e.key==='Tab'){
            const buttons=$draftDialog.find('button:not(:disabled)').get();
            if(!buttons.length){e.preventDefault();return;}
            if(e.shiftKey&&document.activeElement===buttons[0]){e.preventDefault();buttons.at(-1).focus();}
            else if(!e.shiftKey&&document.activeElement===buttons.at(-1)){e.preventDefault();buttons[0].focus();}
        }
    });
    $('#confirm-delete-drafts').on('click',async function(e){
        e.preventDefault(); e.stopPropagation();
        if(!confirming||busy||!confirmedIds.length)return;
        setBusy(true);$draftDialog.find('button').prop('disabled',true);
        const $progress=$('#delete-drafts-progress').prop('hidden',false).text('Checking current draft status…');
        let deleted=0, failed=0, skipped=0, resultMessage='';
        const owner=currentUsername();
        try{
            // Revalidate the exact confirmed IDs using the latest account list;
            // never include newly created drafts or the reported-cards list.
            const fresh=await getAccount();
            const eligible=new Set(eligibleDrafts(fresh).map(card=>String(card.id)));
            const targets=confirmedIds.filter(id=>eligible.has(id));
            skipped=confirmedIds.length-targets.length;
            for(const [index,id] of targets.entries()){
                $progress.text(`Checking draft ${index+1} of ${targets.length}…`);
                try {
                    if (!await verifyDraft(id,owner)) { skipped++; continue; }
                    $progress.text(`Deleting draft ${index+1} of ${targets.length}…`);
                    await deleteCard(id);
                    deleted++;removeCard(fresh,id);if(snapshot)removeCard(snapshot,id);
                } catch(error) {
                    failed++; if(!resultMessage) resultMessage=errorText(error,'A draft could not be verified or deleted.');
                }
            }
            const message=`Deleted ${deleted} draft${deleted===1?'':'s'}.${skipped?' '+skipped+' skipped (no longer eligible).':''}${failed?' '+failed+' failed; these can be retried.':''}`;
            feedback(message,failed>0);
            resultMessage=message+(failed && resultMessage?' '+resultMessage:'');
            try{update_resources(await getAccount());}
            catch{update_resources(fresh);resultMessage+=' Could not refresh the account list.';feedback(resultMessage,true);}
        }catch(error){resultMessage=errorText(error,'Could not verify the current drafts. No deletion started.');feedback(resultMessage,true);}
        finally{
            setBusy(false);
            confirmedIds=[];
            $('#confirm-delete-drafts').prop('disabled',true);
            $('#cancel-delete-drafts').prop('disabled',false).html('<i class="fa-solid fa-xmark" aria-hidden="true"></i> Close');
            $progress.text(resultMessage || 'Finished.');
            // Keep the result visible until the user dismisses it, even on failure.
            document.getElementById('cancel-delete-drafts').focus({preventScroll:true});
        }
    });
    $('#password-open-btn').click(()=>{
        document.getElementById('password-modal-screen').style.display = 'flex';
    });
    $('#cancel-password-btn').click(()=>{
        document.getElementById('password-modal-screen').style.display = 'none';
        $('#password-error').text("");
    });
    $('#cancel-report-btn').click(()=>{
        document.getElementById('report-modal-screen').style.display = 'none';
    });
    $('#confirm-password-btn').click(function(){
        const password=$("#password").val();
        const verify=$("#password-verify").val();
        if(!password) {
            $('#password-error').text("Provide a new password.");
            return;
        }
        if(password!==verify) {
            $('#password-error').text("The new password does not match its verification.");
            return;
        }
        $.ajax({
            url: "/transparency/update_password",
            method: "POST",
            contentType: "application/json",
            data: JSON.stringify({password:password}),
            headers: {"Authorization":"Bearer "+token},
            success: function(res){
                token=res.token;
                document.cookie="access_token="+res.token+"; path=/;";
                $('#password-error').empty();
                $("#password").val("");
                $("#password-verify").val("");
                document.getElementById('password-modal-screen').style.display = 'none';
            },
            error: function(xhr){
                $('#password-error').text(xhr.responseJSON?.error||"Failed to set new password.");
            }
        });
    });


    $(document).on('click', '.close-modal, #report-modal-screen', function (e) {
        if (e.target.id === 'report-modal-screen' || $(e.target).hasClass('close-modal'))
            document.getElementById('report-modal-screen').style.display = 'none';
    });

    theme = localStorage.getItem("theme") || 'light-theme';
    $('#theme-selector').val(theme);
    $('#theme-selector').on('change', function (e) {
        var optionSelected = $("option:selected", this);
        var valueSelected = this.value;
        localStorage.setItem("theme", valueSelected);
        theme = valueSelected;
        setTheme(theme);
    });
});
