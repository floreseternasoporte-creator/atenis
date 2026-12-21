// Atenis — adaptador AWS (Cognito + API/DynamoDB).
// Expone la misma superficie mínima que la app usaba de Firebase
// (auth + database.ref) para que el resto del código no cambie.
(function () {
  var AWS_CFG = {
    apiUrl: 'https://3w5vw15n0h.execute-api.us-east-1.amazonaws.com',
    region: 'us-east-1',
    userPoolId: 'us-east-1_NbV5HFTli',
    clientId: '1qk1hulnrtc85ugiu0c6k3cvj4'
  };
  var COGNITO_URL = 'https://cognito-idp.' + AWS_CFG.region + '.amazonaws.com/';
  var SESSION_KEY = 'atenis_cognito_session';

  function b64urlJson(part) {
    try {
      var s = String(part).replace(/-/g, '+').replace(/_/g, '/');
      while (s.length % 4) s += '=';
      return JSON.parse(atob(s));
    } catch (e) { return {}; }
  }
  function readSession() {
    try { return JSON.parse(localStorage.getItem(SESSION_KEY) || 'null'); } catch (e) { return null; }
  }
  function writeSession(s) {
    try { s ? localStorage.setItem(SESSION_KEY, JSON.stringify(s)) : localStorage.removeItem(SESSION_KEY); } catch (e) {}
  }
  function cognito(action, payload) {
    return fetch(COGNITO_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-amz-json-1.1', 'X-Amz-Target': 'AWSCognitoIdentityProviderService.' + action },
      body: JSON.stringify(payload || {})
    }).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (data) {
        if (!r.ok) {
          var err = new Error(data.message || data.Message || 'Error de acceso');
          err.code = data.__type || 'auth/error';
          throw err;
        }
        return data;
      });
    });
  }
  function sessionUser(s) {
    if (!s || !s.idToken) return null;
    var claims = b64urlJson(String(s.idToken).split('.')[1] || '');
    return {
      uid: claims.sub || '',
      email: claims.email || '',
      displayName: claims.name || '',
      emailVerified: true,
      getIdToken: function () {
        var cur = readSession();
        var c = cur && cur.idToken ? b64urlJson(String(cur.idToken).split('.')[1] || '') : {};
        if (cur && cur.idToken && c.exp && c.exp * 1000 > Date.now() + 120000) return Promise.resolve(cur.idToken);
        if (!cur || !cur.refreshToken) return Promise.resolve(cur ? cur.idToken : '');
        return cognito('InitiateAuth', {
          ClientId: AWS_CFG.clientId, AuthFlow: 'REFRESH_TOKEN_AUTH',
          AuthParameters: { REFRESH_TOKEN: cur.refreshToken }
        }).then(function (res) {
          var a = res.AuthenticationResult || {};
          var next = { idToken: a.IdToken, accessToken: a.AccessToken || cur.accessToken, refreshToken: cur.refreshToken };
          writeSession(next);
          return next.idToken;
        });
      },
      updateProfile: function (p) {
        return cognito('UpdateUserAttributes', {
          AccessToken: (readSession() || {}).accessToken || '',
          UserAttributes: [{ Name: 'name', Value: (p && p.displayName) || '' }]
        }).catch(function () {});
      },
      sendEmailVerification: function () { return Promise.resolve(); },
      delete: function () {
        return cognito('DeleteUser', { AccessToken: (readSession() || {}).accessToken || '' })
          .then(function () { writeSession(null); emitAuth(); });
      }
    };
  }
  var authListeners = [];
  function emitAuth() {
    var u = sessionUser(readSession());
    authListeners.slice().forEach(function (cb) { try { cb(u); } catch (e) {} });
  }
  function storeAuthResult(a) {
    writeSession({ idToken: a.IdToken, accessToken: a.AccessToken, refreshToken: a.RefreshToken });
    emitAuth();
    return sessionUser(readSession());
  }

  var authObj = {
    get currentUser() { return sessionUser(readSession()); },
    onAuthStateChanged: function (cb) {
      authListeners.push(cb);
      setTimeout(function () { try { cb(sessionUser(readSession())); } catch (e) {} }, 0);
      return function () { authListeners = authListeners.filter(function (x) { return x !== cb; }); };
    },
    signInWithEmailAndPassword: function (email, password) {
      return cognito('InitiateAuth', {
        ClientId: AWS_CFG.clientId, AuthFlow: 'USER_PASSWORD_AUTH',
        AuthParameters: { USERNAME: email, PASSWORD: password }
      }).then(function (res) {
        if (res.ChallengeName) { var e = new Error('Acceso no completado'); e.code = 'auth/challenge'; throw e; }
        return { user: storeAuthResult(res.AuthenticationResult || {}) };
      });
    },
    createUserWithEmailAndPassword: function (email, password) {
      return cognito('SignUp', {
        ClientId: AWS_CFG.clientId, Username: email, Password: password,
        UserAttributes: [{ Name: 'email', Value: email }]
      }).then(function () {
        return { user: { uid: '', email: email, updateProfile: function () { return Promise.resolve(); }, sendEmailVerification: function () { return Promise.resolve(); } } };
      });
    },
    confirmSignUp: function (email, code) {
      return cognito('ConfirmSignUp', { ClientId: AWS_CFG.clientId, Username: email, ConfirmationCode: code });
    },
    resendConfirmationCode: function (email) {
      return cognito('ResendConfirmationCode', { ClientId: AWS_CFG.clientId, Username: email });
    },
    sendPasswordResetEmail: function (email) {
      return cognito('ForgotPassword', { ClientId: AWS_CFG.clientId, Username: email });
    },
    confirmPasswordReset: function (email, code, password) {
      return cognito('ConfirmForgotPassword', { ClientId: AWS_CFG.clientId, Username: email, ConfirmationCode: code, Password: password });
    },
    changePassword: function (currentPassword, newPassword) {
      var s = readSession();
      if (!s || !s.accessToken) return Promise.reject(new Error('Sin sesión'));
      return cognito('ChangePassword', {
        AccessToken: s.accessToken, PreviousPassword: currentPassword, ProposedPassword: newPassword
      });
    },
    signOut: function () { writeSession(null); emitAuth(); return Promise.resolve(); }
  };

  function apiFetch(path, opts, expectedUid) {
    opts = opts || {};
    var u = sessionUser(readSession());
    if (expectedUid && (!u || u.uid !== expectedUid)) return Promise.reject(new Error('Cambió la sesión'));
    var tokenP = u ? u.getIdToken() : Promise.resolve('');
    return tokenP.then(function (token) {
      if (expectedUid && b64urlJson(String(token).split('.')[1] || '').sub !== expectedUid) throw new Error('Cambió la sesión');
      var headers = Object.assign({ 'content-type': 'application/json' }, opts.headers || {});
      if (token) headers.authorization = 'Bearer ' + token;
      return fetch(AWS_CFG.apiUrl + path, Object.assign({}, opts, { headers: headers }));
    }).then(function (r) {
      return r.json().catch(function () { return null; }).then(function (data) {
        if (!r.ok) throw new Error((data && data.error) || ('API ' + r.status));
        return data;
      });
    });
  }
  function sanitize(v) {
    if (v && typeof v === 'object') {
      if (v['.sv'] === 'timestamp') return Date.now();
      if (Array.isArray(v)) return v.map(sanitize);
      var out = {};
      Object.keys(v).forEach(function (k) { out[k] = sanitize(v[k]); });
      return out;
    }
    return v;
  }
  var catalogCache = null;
  function getCatalog() {
    if (catalogCache) return Promise.resolve(catalogCache);
    return apiFetch('/catalog').then(function (d) { catalogCache = d || {}; return catalogCache; });
  }
  function getKind(kind) { return apiFetch('/me/' + kind).catch(function () { return null; }); }
  function putKind(kind, data) { return apiFetch('/me/' + kind, { method: 'PUT', body: JSON.stringify(data) }); }
  // El registro AWS anterior era compartido: se conserva para Principal.
  // Desde v2 cada perfil tiene su lista dentro de ese mismo registro.
  var myListWrites = new Map();
  function readMyListEnvelope(raw) {
    if (raw && raw.version === 2 && raw.lists && typeof raw.lists === 'object') return raw.lists;
    return raw == null ? {} : { main: raw };
  }
  function readProfileMyList(uid, slot) {
    return apiFetch('/me/myList', {}, uid).then(function (raw) {
      var lists = readMyListEnvelope(raw);
      return Object.prototype.hasOwnProperty.call(lists, slot) ? lists[slot] : null;
    });
  }
  function writeProfileMyList(uid, slot, value) {
    var previous = myListWrites.get(uid) || Promise.resolve();
    var write = previous.catch(function () {}).then(function () {
      return apiFetch('/me/myList', {}, uid).then(function (raw) {
        var lists = Object.assign({}, readMyListEnvelope(raw));
        var latest = lists[slot];
        // Conserva los cambios que aparecieron desde la primera lectura de la app.
        if (value && value.version === 2 && value.entries) {
          var byId = new Map();
          function collect(entries) {
            Object.values(entries || {}).forEach(function (item) {
              if (!item || item.id == null) return;
              var prev = byId.get(String(item.id));
              var prevAt = prev && (Number(prev.updatedAt) || Date.parse(prev.addedAt) || 0);
              var nowAt = Number(item.updatedAt) || Date.parse(item.addedAt) || 0;
              if (!prev || nowAt > prevAt || (nowAt === prevAt && item.removed)) byId.set(String(item.id), item);
            });
          }
          collect(latest && latest.version === 2 ? latest.entries : latest);
          collect(value.entries);
          lists[slot] = { version: 2, entries: Array.from(byId.values()) };
        } else {
          lists[slot] = value;
        }
        return apiFetch('/me/myList', { method: 'PUT', body: JSON.stringify({ version: 2, lists: lists }) }, uid);
      });
    });
    myListWrites.set(uid, write);
    return write.finally(function () { if (myListWrites.get(uid) === write) myListWrites.delete(uid); });
  }
  function walk(obj, parts) {
    var cur = obj;
    for (var i = 0; i < parts.length; i++) { if (cur == null) return null; cur = cur[parts[i]]; }
    return cur === undefined ? null : cur;
  }
  function setWalk(obj, parts, value) {
    var cur = obj;
    for (var i = 0; i < parts.length - 1; i++) { if (!cur[parts[i]] || typeof cur[parts[i]] !== 'object') cur[parts[i]] = {}; cur = cur[parts[i]]; }
    if (value === null) delete cur[parts[parts.length - 1]]; else cur[parts[parts.length - 1]] = value;
    return obj;
  }
  function snap(value, key) {
    return { val: function () { return value; }, exists: function () { return value !== null && value !== undefined; }, key: key || null };
  }
  function readPath(parts) {
    if (!parts.length) return Promise.resolve(null);
    if (parts[0] === 'catalog') {
      return getCatalog().then(function (c) { return parts.length === 1 ? c : walk(c[parts[1]] || null, parts.slice(2)); });
    }
    if (parts[0] === 'miniDramas' || parts[0] === 'adVideos') return Promise.resolve(null);
    if (parts[0] === 'users') {
      var rest = parts.slice(2);
      if (!rest.length) {
        return Promise.all([getKind('subscription'), getKind('settings')]).then(function (r) {
          var settings = r[1] || {};
          var u = sessionUser(readSession());
          return Object.assign({}, settings, { subscription: r[0] || null, email: u ? u.email : '' });
        });
      }
      if (rest[0] === 'subscription') return getKind('subscription').then(function (d) { return walk(d, rest.slice(1)); });
      if (rest[0] === 'myList') return readProfileMyList(parts[1], 'main').then(function (d) { return walk(d, rest.slice(1)); });
      if (rest[0] === 'profiles') {
        if (rest[2] === 'myList') return readProfileMyList(parts[1], 'profile:' + rest[1]).then(function (d) { return walk(d, rest.slice(3)); });
        return getKind('profiles').then(function (d) { return walk(d, rest.slice(1)); });
      }
      if (rest[0] === 'watchProgress') return getKind('history').then(function (d) { return walk(d || {}, rest.slice(1)); });
      if (rest[0] === 'watchProgressDeletedAt') return getKind('history').then(function (d) { return walk(d || {}, ['deletedAt'].concat(rest.slice(1))); });
      return getKind('settings').then(function (d) { return walk(d || {}, rest); });
    }
    return Promise.resolve(null);
  }
  function writePath(parts, value, merge) {
    value = sanitize(value);
    if (parts[0] === 'catalog' && parts[1] && parts.length > 2) {
      var patch = setWalk({}, parts.slice(2), value);
      return apiFetch('/catalog/' + encodeURIComponent(parts[1]), { method: 'PUT', body: JSON.stringify(patch) })
        .then(function () { catalogCache = null; });
    }
    if (parts[0] === 'catalog' && parts[1]) {
      if (value === null) return apiFetch('/catalog/' + encodeURIComponent(parts[1]), { method: 'DELETE' }).then(function () { catalogCache = null; });
      var put = function (data) {
        return apiFetch('/catalog/' + encodeURIComponent(parts[1]), { method: 'PUT', body: JSON.stringify(data) })
          .then(function () { catalogCache = null; });
      };
      // Contadores: el incremento viaja SOLO ({viewsDelta:1}), tal como
      // lo espera la Lambda. Antes se mezclaba con la ficha entera: el
      // servidor lo rechazaba a usuarios normales y al admin le guardaba
      // el delta crudo sin sumar, y el contador quedó siempre en cero.
      var keys = value && typeof value === 'object' ? Object.keys(value) : [];
      var isSignal = keys.length === 1 &&
        ['viewsDelta', 'searchDelta', 'watchDelta', 'ratings'].indexOf(keys[0]) !== -1;
      if (isSignal) return put(value);
      var freshCatalog = function () {
        return apiFetch('/catalog').then(function (d) { catalogCache = d || {}; return catalogCache; })
          .catch(function () { return getCatalog(); });
      };
      if (merge) {
        // Mezclar sobre el catálogo recién traído, no sobre la caché,
        // para no revertir contadores ni ediciones de otros.
        return freshCatalog().then(function (c) { return put(Object.assign({}, c[parts[1]] || {}, value)); });
      }
      // Guardado completo (editor): la ficha no trae contadores, así que
      // se conservan los del servidor en vez de borrarlos al editar.
      return freshCatalog().then(function (c) {
        var existing = c[parts[1]] || {};
        var data = Object.assign({}, value);
        ['views', 'searchCount', 'watchSeconds', 'lastSignalAt', 'ratings'].forEach(function (f) {
          if (data[f] === undefined && existing[f] !== undefined) data[f] = existing[f];
        });
        delete data.viewsDelta; delete data.searchDelta; delete data.watchDelta;
        return put(data);
      });
    }
    if (parts[0] === 'catalog' || parts[0] === 'miniDramas' || parts[0] === 'adVideos') return Promise.resolve();
    if (parts[0] === 'users') {
      var rest = parts.slice(2);
      if (!rest.length) {
        var v = value || {};
        var jobs = [];
        if ('subscription' in v) jobs.push(putKind('subscription', v.subscription));
        var settings = Object.assign({}, v); delete settings.subscription;
        jobs.push(putKind('settings', settings));
        return Promise.all(jobs);
      }
      if (rest[0] === 'subscription') {
        if (rest.length === 1) return putKind('subscription', value);
        return getKind('subscription').then(function (d) { return putKind('subscription', setWalk(d || {}, rest.slice(1), value)); });
      }
      if (rest[0] === 'myList') return writeProfileMyList(parts[1], 'main', value);
      if (rest[0] === 'profiles' && rest[2] === 'myList') return writeProfileMyList(parts[1], 'profile:' + rest[1], value);
      if (rest[0] === 'profiles') {
        return getKind('profiles').then(function (d) {
          var base = d || {};
          if (rest.length === 1) return putKind('profiles', value);
          return putKind('profiles', setWalk(base, rest.slice(1), value));
        });
      }
      if (rest[0] === 'watchProgress') {
        return getKind('history').then(function (d) {
          var base = d || {};
          if (rest.length === 1) return putKind('history', value);
          return putKind('history', setWalk(base, rest.slice(1), value));
        });
      }
      if (rest[0] === 'watchProgressDeletedAt') {
        return getKind('history').then(function (d) {
          return putKind('history', setWalk(d || {}, ['deletedAt'].concat(rest.slice(1)), value));
        });
      }
      return getKind('settings').then(function (d) { return putKind('settings', setWalk(d || {}, rest, value)); });
    }
    return Promise.resolve();
  }
  function makeRef(path) {
    var parts = String(path || '').split('/').filter(Boolean);
    var ref = {
      key: parts[parts.length - 1] || null,
      once: function () { return readPath(parts).then(function (v) { return snap(v, ref.key); }); },
      on: function (ev, cb) { readPath(parts).then(function (v) { try { cb(snap(v, ref.key)); } catch (e) {} }); return cb; },
      off: function () {},
      set: function (v) { return writePath(parts, v, false); },
      update: function (v) { return writePath(parts, v, true); },
      remove: function () { return writePath(parts, null, false); },
      push: function () {
        var key = 'p' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
        var childRef = makeRef(parts.concat(key).join('/'));
        childRef.key = key;
        return childRef;
      },
      child: function (p) { return makeRef(parts.concat(String(p).split('/').filter(Boolean)).join('/')); },
      transaction: function (fn) {
        return readPath(parts).then(function (cur) {
          var next = fn(cur);
          if (next === undefined) return { committed: false };
          return writePath(parts, next, false).then(function () { return { committed: true, snapshot: snap(next, ref.key) }; });
        });
      }
    };
    return ref;
  }
  var dbObj = { ref: function (p) { return makeRef(p); } };

  window.firebase = {
    apps: [{}],
    initializeApp: function () {},
    auth: function () { return authObj; },
    database: Object.assign(function () { return dbObj; }, { ServerValue: { TIMESTAMP: { '.sv': 'timestamp' } } }),
    storage: function () { return null; }
  };
  window.ATENIS_REFRESH_CATALOG = function () {
    return apiFetch('/catalog').then(function (d) { catalogCache = d || {}; return catalogCache; });
  };
  window.ATENIS_LIVE_CHAT = {
    list: function () { return apiFetch('/liveChat'); },
    send: function (text) { return apiFetch('/liveChat', { method: 'POST', body: JSON.stringify({ text: text }) }); },
    presence: function () { return apiFetch('/liveChat/presence', { method: 'POST', body: '{}' }); }
  };
  window.ATENIS_AWS = AWS_CFG;
})();
