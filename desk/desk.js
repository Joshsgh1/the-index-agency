/* The Desk: discussion under each market brief.
   Talks to Supabase when desk/config.js has keys, otherwise runs a local preview store. */
(function () {
  var cfg = window.DESK_CONFIG || {};
  var LIVE = !!(cfg.supabaseUrl && cfg.supabaseAnonKey);
  /* Without keys, the browser only preview runs on your own machine; the public site says the discussion is opening soon */
  var PREVIEW = !LIVE && /^(localhost|127\.0\.0\.1|)$/.test(location.hostname);
  var SUPABASE_JS = 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.45.4/dist/umd/supabase.min.js';

  /* ── Stores ── */

  function supabaseStore(sb) {
    var user = null;
    return {
      init: function (onChange) {
        sb.auth.onAuthStateChange(function (_e, session) {
          user = session ? session.user : null;
          onChange();
        });
        return sb.auth.getSession().then(function (r) { user = r.data.session ? r.data.session.user : null; });
      },
      user: function () {
        if (!user) return null;
        var m = user.user_metadata || {};
        return { id: user.id, name: m.name || m.full_name || '', avatar: m.picture || m.avatar_url || '' };
      },
      signIn: function () {
        return sb.auth.signInWithOAuth({
          provider: 'linkedin_oidc',
          options: { redirectTo: location.origin + location.pathname + '#discussion' }
        });
      },
      signOut: function () { return sb.auth.signOut(); },
      getProfile: function (id) {
        return sb.from('profiles').select('*').eq('id', id).maybeSingle().then(ok);
      },
      saveProfile: function (p) {
        return sb.from('profiles').upsert(p).then(ok);
      },
      list: function (slug) {
        var uid = user && user.id;
        return Promise.all([
          sb.from('comments')
            .select('id,parent_id,body,asset_class,story,kind,created_at,author_id,profiles!comments_author_id_fkey(display_name,role,firm,category,avatar_url),votes(count)')
            .eq('brief_slug', slug).then(ok),
          uid ? sb.from('votes').select('comment_id').eq('user_id', uid).then(ok) : Promise.resolve([])
        ]).then(function (r) {
          var mine = {};
          r[1].forEach(function (v) { mine[v.comment_id] = true; });
          return r[0].map(function (c) {
            return {
              id: c.id, parent_id: c.parent_id, body: c.body, asset_class: c.asset_class, story: c.story, kind: c.kind,
              created_at: c.created_at, own: c.author_id === uid, author: c.profiles || {},
              votes: (c.votes && c.votes[0] && c.votes[0].count) || 0, voted: !!mine[c.id]
            };
          });
        });
      },
      add: function (c) {
        return sb.from('comments').insert({
          brief_slug: c.slug, parent_id: c.parent_id || null, body: c.body,
          asset_class: c.asset_class || null, story: c.story || null, kind: c.kind || 'comment'
        }).then(ok);
      },
      remove: function (id) { return sb.from('comments').delete().eq('id', id).then(ok); },
      vote: function (id, on) {
        return (on ? sb.from('votes').insert({ comment_id: id })
                   : sb.from('votes').delete().eq('comment_id', id).eq('user_id', user.id)).then(ok);
      },
      report: function (id) { return sb.from('reports').insert({ comment_id: id }).then(ok); },
      counts: function (slugs) {
        return sb.from('comments').select('brief_slug').in('brief_slug', slugs).then(ok).then(tally);
      }
    };
  }

  function ok(r) { if (r.error) throw r.error; return r.data; }
  function tally(rows) { var n = {}; rows.forEach(function (r) { n[r.brief_slug] = (n[r.brief_slug] || 0) + 1; }); return n; }

  function localStore() {
    var KEY = 'indexDeskPreview';
    function load() { try { return JSON.parse(localStorage.getItem(KEY)) || {}; } catch (e) { return {}; } }
    function save(d) { try { localStorage.setItem(KEY, JSON.stringify(d)); } catch (e) {} }
    var d = load();
    d.comments = d.comments || []; d.votes = d.votes || {}; d.profiles = d.profiles || {};
    var cb = function () {};
    function done(v) { save(d); return Promise.resolve(v); }
    return {
      init: function (onChange) { cb = onChange; return Promise.resolve(); },
      user: function () { return d.user || null; },
      signIn: function () { d.user = { id: 'preview', name: '', avatar: '' }; save(d); cb(); return Promise.resolve(); },
      signOut: function () { d.user = null; save(d); cb(); return Promise.resolve(); },
      getProfile: function (id) { return Promise.resolve(d.profiles[id] || null); },
      saveProfile: function (p) { d.profiles[p.id] = p; return done(p); },
      list: function (slug) {
        var uid = d.user && d.user.id;
        return Promise.resolve(d.comments.filter(function (c) { return c.brief_slug === slug; }).map(function (c) {
          var voters = d.votes[c.id] || {};
          return {
            id: c.id, parent_id: c.parent_id, body: c.body, asset_class: c.asset_class, story: c.story, kind: c.kind,
            created_at: c.created_at, own: c.author_id === uid, author: d.profiles[c.author_id] || {},
            votes: Object.keys(voters).length, voted: !!voters[uid]
          };
        }));
      },
      add: function (c) {
        d.comments.push({ id: Date.now(), brief_slug: c.slug, parent_id: c.parent_id || null, body: c.body,
          asset_class: c.asset_class || null, story: c.story || null, kind: c.kind || 'comment', author_id: d.user.id,
          created_at: new Date().toISOString() });
        return done();
      },
      remove: function (id) {
        d.comments = d.comments.filter(function (c) { return c.id !== id && c.parent_id !== id; });
        return done();
      },
      vote: function (id, on) {
        d.votes[id] = d.votes[id] || {};
        if (on) d.votes[id][d.user.id] = true; else delete d.votes[id][d.user.id];
        return done();
      },
      report: function () { return Promise.resolve(); },
      counts: function (slugs) {
        return Promise.resolve(tally(d.comments.filter(function (c) { return slugs.indexOf(c.brief_slug) > -1; })));
      }
    };
  }

  /* ── Helpers ── */

  function $(id) { return document.getElementById(id); }
  function el(tag, cls, text) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  }
  function initials(name) {
    return (name || '?').split(/\s+/).filter(Boolean).slice(0, 2).map(function (w) { return w[0]; }).join('').toUpperCase();
  }
  function avatar(a) {
    var box = el('div', 'avatar');
    if (a.avatar_url) { var img = el('img'); img.src = a.avatar_url; img.alt = ''; img.referrerPolicy = 'no-referrer'; box.appendChild(img); }
    else box.textContent = initials(a.display_name);
    return box;
  }
  function ago(iso) {
    var s = (Date.now() - new Date(iso)) / 1000;
    if (s < 60) return 'just now';
    if (s < 3600) return Math.floor(s / 60) + 'm ago';
    if (s < 86400) return Math.floor(s / 3600) + 'h ago';
    if (s < 86400 * 7) return Math.floor(s / 86400) + 'd ago';
    return new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
  }
  function plural(n, w) { return n + ' ' + w + (n === 1 ? '' : 's'); }

  /* ── Brief page ── */

  function briefPage(store) {
    var section = $('discussion');
    var slug = section.getAttribute('data-brief');
    var state = { sort: 'top', asset: '', profile: null, comments: [] };

    if (!LIVE) {
      var b = $('desk-banner');
      b.textContent = 'Preview mode. Comments are saved in this browser only and nobody else can see them. Add the Supabase keys to desk/config.js to open the discussion to everyone.';
      b.hidden = false;
    }

    function refreshAuth() {
      var u = store.user();
      if (!u) { state.profile = null; showComposer(); return load(); }
      return store.getProfile(u.id).then(function (p) {
        state.profile = p;
        if (!p) openProfile(u);
        showComposer();
        return load();
      }).catch(showError);
    }

    function showComposer() {
      var signedIn = !!(store.user() && state.profile);
      $('composer-signed-out').hidden = signedIn;
      $('composer-form').hidden = !signedIn;
      var who = $('composer-who');
      who.textContent = '';
      if (signedIn) {
        var p = state.profile;
        who.appendChild(avatar(p));
        var t = el('div');
        t.appendChild(el('div', 'c-name', p.display_name));
        t.appendChild(el('div', 'c-role', [p.role, p.firm || 'Independent'].filter(Boolean).join(' · ')));
        who.appendChild(t);
      }
    }

    function openProfile(u) {
      $('p-name').value = u.name || '';
      $('profile-modal').hidden = false;
      $('p-name').focus();
    }

    $('profile-form').addEventListener('submit', function (e) {
      e.preventDefault();
      var u = store.user();
      var p = {
        id: u.id,
        display_name: $('p-name').value.trim(),
        role: $('p-role').value.trim(),
        firm: $('p-firm').value.trim() || null,
        category: $('p-cat').value,
        avatar_url: u.avatar || null
      };
      store.saveProfile(p).then(function () {
        state.profile = p;
        $('profile-modal').hidden = true;
        showComposer();
        load();
      }).catch(showError);
    });
    $('p-cancel').addEventListener('click', function () { $('profile-modal').hidden = true; store.signOut(); });

    $('btn-signin').addEventListener('click', function () { store.signIn().catch(showError); });
    $('btn-signout').addEventListener('click', function (e) { e.preventDefault(); store.signOut(); });

    $('composer-form').addEventListener('submit', function (e) {
      e.preventDefault();
      var body = $('c-body').value.trim();
      if (!body) return;
      var btn = $('c-submit');
      btn.disabled = true;
      var kind = document.querySelector('input[name="c-kind"]:checked').value;
      store.add({ slug: slug, body: body, asset_class: $('c-asset').value, story: +$('c-story').value || null, kind: kind })
        .then(function () { $('c-body').value = ''; state.sort = kind === 'question' ? 'questions' : 'new'; syncSort(); return load(); })
        .catch(showError)
        .then(function () { btn.disabled = false; });
    });

    var PLACEHOLDER = {
      comment: $('c-body').placeholder,
      question: 'What would you like explained? No question is too basic. For example: why do bond prices fall when interest rates rise?'
    };
    document.querySelectorAll('input[name="c-kind"]').forEach(function (r) {
      r.addEventListener('change', function () { $('c-body').placeholder = PLACEHOLDER[r.value]; });
    });

    document.querySelectorAll('.sort button').forEach(function (b) {
      b.addEventListener('click', function () { state.sort = b.getAttribute('data-sort'); syncSort(); render(); });
    });
    function syncSort() {
      document.querySelectorAll('.sort button').forEach(function (b) { b.classList.toggle('on', b.getAttribute('data-sort') === state.sort); });
    }
    $('filter-asset').addEventListener('change', function () { state.asset = this.value; render(); });

    document.querySelectorAll('.story-discuss').forEach(function (b) {
      b.addEventListener('click', function () {
        $('c-story').value = b.getAttribute('data-story');
        section.scrollIntoView({ behavior: 'smooth' });
        setTimeout(function () { (store.user() && state.profile ? $('c-body') : $('btn-signin')).focus({ preventScroll: true }); }, 500);
      });
    });

    function load() {
      return store.list(slug).then(function (rows) { state.comments = rows; render(); }).catch(showError);
    }

    function storyTitle(n) {
      var o = $('c-story').querySelector('option[value="' + n + '"]');
      return o ? 'Story ' + o.textContent.split(' · ')[0] : null;
    }

    function render() {
      var thread = $('thread');
      thread.textContent = '';
      var all = state.comments;
      var top = all.filter(function (c) { return !c.parent_id; });
      if (state.asset) top = top.filter(function (c) { return (c.asset_class || 'General') === state.asset; });
      function replies(c) { return all.filter(function (r) { return r.parent_id === c.id; }).length; }
      if (state.sort === 'questions') {
        top = top.filter(function (c) { return c.kind === 'question'; });
        top.sort(function (a, b) { return (replies(a) > 0) - (replies(b) > 0) || new Date(b.created_at) - new Date(a.created_at); });
      } else {
        top.sort(state.sort === 'top'
          ? function (a, b) { return b.votes - a.votes || new Date(b.created_at) - new Date(a.created_at); }
          : function (a, b) { return new Date(b.created_at) - new Date(a.created_at); });
      }

      var count = document.querySelector('[data-comment-count]');
      if (count) count.textContent = all.length ? plural(all.length, 'comment') + ', join the discussion' : 'Join the discussion';

      if (!top.length) {
        thread.appendChild(el('p', 'empty', state.sort === 'questions' ? 'No questions yet. Ask the first one.'
          : all.length ? 'No comments in this asset class yet.' : 'No comments yet. Start the discussion.'));
        return;
      }
      top.forEach(function (c) {
        var node = commentNode(c);
        var kids = all.filter(function (r) { return r.parent_id === c.id; })
          .sort(function (a, b) { return new Date(a.created_at) - new Date(b.created_at); });
        if (kids.length) {
          var box = el('div', 'replies');
          kids.forEach(function (k) { box.appendChild(commentNode(k, true)); });
          node.appendChild(box);
        }
        thread.appendChild(node);
      });
    }

    function commentNode(c, isReply) {
      var a = c.author;
      var n = el('div', 'comment');
      var head = el('div', 'c-head');
      head.appendChild(avatar(a));
      var who = el('div');
      who.appendChild(el('div', 'c-name', a.display_name || 'Member'));
      who.appendChild(el('div', 'c-role', [a.role, a.firm || 'Independent'].filter(Boolean).join(' · ')));
      head.appendChild(who);
      n.appendChild(head);

      var tags = el('div', 'c-tags');
      if (c.kind === 'question') tags.appendChild(el('span', 'tag question', 'Question'));
      if (a.category) tags.appendChild(el('span', 'tag cat', a.category));
      if (c.asset_class) tags.appendChild(el('span', 'tag', c.asset_class));
      if (c.story && storyTitle(c.story)) tags.appendChild(el('span', 'tag', storyTitle(c.story)));
      if (tags.childNodes.length) n.appendChild(tags);

      n.appendChild(el('div', 'c-body', c.body));

      var acts = el('div', 'c-actions');
      var up = el('button', c.voted ? 'voted' : '');
      up.innerHTML = '<i class="ti ti-arrow-big-up"></i>';
      up.appendChild(document.createTextNode(String(c.votes)));
      up.title = 'Insightful';
      up.addEventListener('click', function () {
        if (!requireAuth()) return;
        store.vote(c.id, !c.voted).then(load).catch(showError);
      });
      acts.appendChild(up);

      if (!isReply) {
        var rep = el('button', '', c.kind === 'question' ? 'Answer' : 'Reply');
        rep.addEventListener('click', function () { if (requireAuth()) toggleReply(n, c); });
        acts.appendChild(rep);
      }
      if (c.own) {
        var del = el('button', '', 'Delete');
        del.addEventListener('click', function () {
          if (del.getAttribute('data-armed')) store.remove(c.id).then(load).catch(showError);
          else { del.setAttribute('data-armed', '1'); del.textContent = 'Confirm delete'; }
        });
        acts.appendChild(del);
      } else {
        var flag = el('button', '', 'Report');
        flag.addEventListener('click', function () {
          if (!requireAuth()) return;
          store.report(c.id).then(function () { flag.textContent = 'Reported'; flag.disabled = true; }).catch(showError);
        });
        acts.appendChild(flag);
      }
      acts.appendChild(el('span', 'c-time', ago(c.created_at)));
      n.appendChild(acts);
      return n;
    }

    function toggleReply(node, parent) {
      var existing = node.querySelector(':scope > .reply-box');
      if (existing) { existing.remove(); return; }
      var box = el('form', 'reply-box');
      var ta = el('textarea'); ta.rows = 3; ta.maxLength = 4000; ta.required = true; ta.placeholder = (parent.kind === 'question' ? 'Answer ' : 'Reply to ') + (parent.author.display_name || 'this comment');
      var go = el('button', 'btn-primary', 'Reply'); go.type = 'submit';
      box.appendChild(ta); box.appendChild(go);
      box.addEventListener('submit', function (e) {
        e.preventDefault();
        if (!ta.value.trim()) return;
        go.disabled = true;
        store.add({ slug: slug, parent_id: parent.id, body: ta.value.trim(), asset_class: parent.asset_class, story: parent.story, kind: 'comment' })
          .then(load).catch(showError);
      });
      node.insertBefore(box, node.querySelector('.replies'));
      ta.focus();
    }

    function requireAuth() {
      if (store.user() && state.profile) return true;
      section.scrollIntoView({ behavior: 'smooth' });
      $('btn-signin').focus({ preventScroll: true });
      return false;
    }

    function showError(err) {
      var b = $('desk-banner');
      b.textContent = 'Something went wrong: ' + ((err && err.message) || err) + '. Please try again.';
      b.hidden = false;
    }

    return store.init(refreshAuth).then(refreshAuth);
  }

  /* ── Desk index: comment counts on cards ── */

  function indexPage(store) {
    var spans = document.querySelectorAll('[data-count-for]');
    var slugs = Array.prototype.map.call(spans, function (s) { return s.getAttribute('data-count-for'); });
    return store.init(function () {}).then(function () { return store.counts(slugs); }).then(function (n) {
      spans.forEach(function (s) {
        var c = n[s.getAttribute('data-count-for')] || 0;
        if (c) s.textContent = plural(c, 'comment');
      });
    }).catch(function () {});
  }

  /* ── Boot ── */

  function comingSoon() {
    if (!document.getElementById('discussion')) return;
    $('composer').hidden = true;
    document.querySelector('.thread-tools').hidden = true;
    $('thread').textContent = '';
    $('thread').appendChild(el('p', 'empty', 'The discussion opens shortly. Sign in with LinkedIn will appear here, so fund managers, advisers and allocators can say how they read each brief.'));
    document.querySelectorAll('.story-discuss').forEach(function (b) { b.hidden = true; });
  }

  function start(store) {
    if (document.getElementById('discussion')) briefPage(store);
    else if (document.querySelector('[data-count-for]')) indexPage(store);
  }

  if (LIVE) {
    var s = document.createElement('script');
    s.src = SUPABASE_JS;
    s.onload = function () { start(supabaseStore(window.supabase.createClient(cfg.supabaseUrl, cfg.supabaseAnonKey))); };
    document.head.appendChild(s);
  } else if (PREVIEW) {
    start(localStore());
  } else {
    comingSoon();
  }
})();
