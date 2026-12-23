// ==UserScript==
// @name         GeoFS TCAS System
// @namespace    http://tampermonkey.net/
// @version      2.7
// @description  GeoFS TCAS simulator with improved TA/RA logic, audio, movable UI and diagnostics
// @author       NOT AMYY
// @match        https://www.geo-fs.com/*
// @match        https://geo-fs.com/*
// @grant        none
// ==/UserScript==

(function () {
    "use strict";

    console.log("[TCAS] GeoFS TCAS System v2.7 starting...");

    // ==========================================
    // AUDIO SETTINGS
    // ==========================================

    const AUDIO_BASE =
        "https://bruh0000-sad2.github.io/TCAS-Audio/";

    const AUDIO = {
        traffic: "737-tcas-traffic.wav",
        clear: "clear-of-conflict.wav",
        descend: "descend-descend.wav",
        increaseDescend: "increase-descend.wav",
        crossingMaintain:
            "maintain-vertical-speed-crossing-maintain.wav",
        maintain:
            "maintain-vertical-speed-maintain.wav",
        monitor: "monitor-vertical-speed.wav",
        climbNow: "tcas-climb-now.wav",
        increaseClimb: "tcas-increase-climb-fixed.wav",
        testPass: "tcas-test-pass.wav",
        testFail: "tcas-test-fail.wav"
    };

    const TEST_SEQUENCE = [
        "traffic",
        "monitor",
        "descend",
        "increaseDescend",
        "maintain",
        "crossingMaintain",
        "climbNow",
        "increaseClimb",
        "clear"
    ];

    // ==========================================
    // SETTINGS  (distances NM, altitudes feet)
    // ==========================================

    const SETTINGS = {
        enabled: true,
        testRunning: false,

        // Traffic Advisory (TA) volume
        taDistanceNM: 6.0,
        taAltitudeFt: 850,

        // Resolution Advisory (RA) volume
        raDistanceNM: 3.0,
        raAltitudeFt: 600,

        // Corrective / “increase” RA (closer)
        hardRaDistanceNM: 1.5,
        hardRaAltitudeFt: 350,

        // Ignore traffic far above/below (no threat)
        maxVerticalSepFt: 2500,

        // Min ground speed (kt) / AGL (ft) before TCAS is active in air
        minAglFt: 900,

        // Don’t re-play the same callout more often than this (ms)
        alertCooldownMs: 8000,

        updateInterval: 800
    };

    let currentAudio = null;
    let currentTestName = null;
    let testCancelled = false;
    let lastAlert = "";
    let lastAlertTime = 0;
    let clearArmed = false; // only announce CLEAR after a real TA/RA

    // ==========================================
    // AUDIO FUNCTIONS
    // ==========================================

    function audioURL(name) {
        return AUDIO_BASE + AUDIO[name];
    }

    function stopAudio() {
        if (currentAudio) {
            currentAudio.pause();
            currentAudio.currentTime = 0;
            currentAudio = null;
        }
    }

    function play(name) {
        if (!AUDIO[name]) {
            console.error("[TCAS] Unknown audio:", name);
            return;
        }

        stopAudio();

        const sound = new Audio(audioURL(name));
        currentAudio = sound;

        sound.play().catch(error => {
            console.error(
                "[TCAS] AUDIO PLAYBACK FAILED:",
                AUDIO[name],
                error
            );

            if (currentAudio === sound) {
                currentAudio = null;
            }

            setStatus("AUDIO FAILED: " + AUDIO[name]);
        });

        sound.addEventListener("ended", () => {
            if (currentAudio === sound) {
                currentAudio = null;
            }
        });

        sound.addEventListener("error", () => {
            console.error(
                "[TCAS] FAILED AUDIO:",
                name,
                sound.error
            );

            if (currentAudio === sound) {
                currentAudio = null;
            }

            setStatus("AUDIO FAILED: " + AUDIO[name]);
        });
    }

    function preloadAudio() {
        Object.keys(AUDIO).forEach(name => {
            const sound = new Audio();
            sound.src = audioURL(name);
            sound.preload = "auto";
            sound.load();
        });

        console.log("[TCAS] Audio preload complete.");
    }

    // ==========================================
    // TEST AUDIO PLAYBACK
    // ==========================================

    function playTestSound(name) {
        return new Promise((resolve, reject) => {
            const sound = new Audio(audioURL(name));
            let finished = false;

            currentAudio = sound;

            const timeout = setTimeout(() => {
                fail(new Error("Audio playback timed out."));
            }, 30000);

            function cleanup() {
                clearTimeout(timeout);
                sound.removeEventListener("ended", success);
                sound.removeEventListener("error", onError);

                if (currentAudio === sound) {
                    currentAudio = null;
                }
            }

            function success() {
                if (finished) return;
                finished = true;
                cleanup();
                resolve();
            }

            function fail(error) {
                if (finished) return;
                finished = true;

                sound.pause();
                cleanup();
                reject(error);
            }

            function onError() {
                fail(new Error(
                    "Audio loading/decoding error. Code: " +
                    (sound.error ? sound.error.code : "unknown")
                ));
            }

            sound.addEventListener("ended", success);
            sound.addEventListener("error", onError);

            sound.play().catch(fail);
        });
    }

    async function runTest() {
        if (SETTINGS.testRunning) return;

        SETTINGS.testRunning = true;
        testCancelled = false;

        testButton.disabled = true;
        setStatus("TCAS TEST STARTING...");

        console.log("[TCAS] Starting audio test.");

        try {
            for (const name of TEST_SEQUENCE) {
                if (testCancelled) {
                    throw new Error("Test cancelled.");
                }

                currentTestName = name;

                setStatus("PLAYING: " + AUDIO[name]);

                console.log(
                    "[TCAS] TEST AUDIO:",
                    AUDIO[name]
                );

                await playTestSound(name);

                await new Promise(resolve =>
                    setTimeout(resolve, 350)
                );
            }

            currentTestName = null;
            setStatus("TCAS TEST PASSED");

            console.log("[TCAS] TEST PASSED.");

            play("testPass");

        } catch (error) {
            console.error(
                "[TCAS] FAILED AUDIO:",
                currentTestName,
                error
            );

            const failedName = currentTestName;
            currentTestName = null;
            stopAudio();

            setStatus(
                "FAILED: " +
                (AUDIO[failedName] || "TEST AUDIO")
            );

            play("testFail");

        } finally {
            SETTINGS.testRunning = false;
            testButton.disabled = false;
        }
    }

    // ==========================================
    // GEOFS AIRCRAFT DATA
    // ==========================================

    function getOwnAircraft() {
        return window.geofs?.aircraft?.instance || null;
    }

    function getOwnPosition() {
        const aircraft = getOwnAircraft();
        if (!aircraft) return null;

        if (typeof aircraft.getCoordinates === "function") {
            try {
                const c = aircraft.getCoordinates();
                if (c && Number.isFinite(Number(c[0]))) return c;
            } catch (_) {}
        }

        return aircraft.llaLocation ||
            aircraft.lla ||
            aircraft.coordinates ||
            null;
    }

    function isOnGround() {
        const aircraft = getOwnAircraft();
        if (!aircraft) return true;

        if (aircraft.groundContact === true || aircraft.isOnGround === true) {
            return true;
        }

        // Fallback: very low AGL
        const agl = getOwnAglFt();
        return agl != null && agl < 20;
    }

    /** Own altitude above ground, feet (best effort). */
    function getOwnAglFt() {
        const aircraft = getOwnAircraft();
        const anim = window.geofs?.animation?.values;

        if (anim && typeof anim.altitude === "number") {
            // Often already feet AGL or MSL depending on build — prefer explicit AGL keys
        }
        if (anim && typeof anim.elevAboveGround === "number") {
            return anim.elevAboveGround * (anim.elevAboveGround < 500 ? 3.28084 : 1);
        }
        if (anim && typeof anim.groundElevation === "number" && typeof anim.altitude === "number") {
            // altitude often feet MSL, groundElevation meters or feet — heuristic
            let elev = anim.groundElevation;
            let alt = anim.altitude;
            if (elev < 10000 && alt > elev * 2) {
                // elev likely meters
                elev *= 3.28084;
            }
            return alt - elev;
        }

        const pos = getOwnPosition();
        if (pos && Number.isFinite(Number(pos[2]))) {
            // lla alt is meters MSL — without terrain, treat as crude AGL proxy only when low
            return Number(pos[2]) * 3.28084;
        }
        return null;
    }

    /** Vertical speed feet/min if available. */
    function getOwnVerticalSpeedFpm() {
        const anim = window.geofs?.animation?.values;
        if (!anim) return 0;

        const candidates = [
            anim.verticalSpeed,
            anim.vSpeed,
            anim.climbrate,
            anim.climbRate
        ];

        for (const v of candidates) {
            if (typeof v === "number" && Number.isFinite(v)) {
                // GeoFS often uses m/s or ft/s — normalize roughly to fpm
                const abs = Math.abs(v);
                if (abs < 50) {
                    // likely m/s
                    return v * 196.85;
                }
                if (abs < 200) {
                    // likely ft/s
                    return v * 60;
                }
                return v; // already fpm-ish
            }
        }
        return 0;
    }

    function getTrafficList() {
        const mp = window.multiplayer;
        if (!mp) return [];

        // Prefer arrays GeoFS exposes for other players
        if (Array.isArray(mp.visibleUsers)) return mp.visibleUsers;
        if (Array.isArray(mp.users)) return mp.users;

        // Sometimes users is a map/object keyed by id
        if (mp.users && typeof mp.users === "object") {
            return Object.values(mp.users);
        }
        if (mp.visibleUsers && typeof mp.visibleUsers === "object") {
            return Object.values(mp.visibleUsers);
        }

        return [];
    }

    // ==========================================
    // DISTANCE / ALTITUDE
    // ==========================================

    function toRadians(value) {
        return value * Math.PI / 180;
    }

    function distanceNM(a, b) {
        if (!a || !b) return Infinity;

        const lat1 = Number(a[0]);
        const lon1 = Number(a[1]);
        const lat2 = Number(b[0]);
        const lon2 = Number(b[1]);

        if (![lat1, lon1, lat2, lon2].every(Number.isFinite)) {
            return Infinity;
        }

        const dLat = toRadians(lat2 - lat1);
        const dLon = toRadians(lon2 - lon1);

        const value =
            Math.sin(dLat / 2) ** 2 +
            Math.cos(toRadians(lat1)) *
            Math.cos(toRadians(lat2)) *
            Math.sin(dLon / 2) ** 2;

        return 2 * 3440.065 * Math.atan2(
            Math.sqrt(value),
            Math.sqrt(1 - value)
        );
    }

    /** Convert position altitude (meters MSL from LLA) to feet. */
    function altFtFromLla(position) {
        if (!position) return 0;
        const m = Number(position[2]);
        if (!Number.isFinite(m)) return 0;
        return m * 3.28084;
    }

    function getTrafficPosition(user) {
        if (!user) return null;

        return user.lastUpdate?.co ||
            user.referencePoint?.lla ||
            user.llaLocation ||
            user.lla ||
            user.coordinates ||
            user.aircraft?.llaLocation ||
            null;
    }

    function getTrafficVerticalSpeedFpm(user) {
        // Best-effort from multiplayer update packets if present
        const u = user?.lastUpdate || user;
        const candidates = [
            u?.vs,
            u?.verticalSpeed,
            u?.vSpeed,
            user?.verticalSpeed
        ];
        for (const v of candidates) {
            if (typeof v === "number" && Number.isFinite(v)) {
                const abs = Math.abs(v);
                if (abs < 50) return v * 196.85;
                if (abs < 200) return v * 60;
                return v;
            }
        }
        return 0;
    }

    /**
     * Find the most threatening nearby aircraft (not simply nearest in NM).
     * Score blends range and vertical separation.
     */
    function getThreatTraffic() {
        const ownPosition = getOwnPosition();
        if (!ownPosition) return null;

        const ownAlt = altFtFromLla(ownPosition);
        let best = null;
        let bestScore = Infinity;

        for (const user of getTrafficList()) {
            // Skip self if marked
            if (user === getOwnAircraft()) continue;
            if (user?.isCurrentUser || user?.current) continue;

            const trafficPosition = getTrafficPosition(user);
            if (!trafficPosition) continue;

            const distance = distanceNM(ownPosition, trafficPosition);
            if (!Number.isFinite(distance) || distance > 40) continue;

            const trafAlt = altFtFromLla(trafficPosition);
            const dAlt = trafAlt - ownAlt; // + = traffic above us
            const absDAlt = Math.abs(dAlt);

            if (absDAlt > SETTINGS.maxVerticalSepFt) continue;

            // Simple threat score: horizontal NM + vertical/1000
            const score = distance + absDAlt / 1000;

            if (score < bestScore) {
                bestScore = score;
                best = {
                    distance,
                    dAltFt: dAlt,
                    absDAltFt: absDAlt,
                    ownAltFt: ownAlt,
                    trafAltFt: trafAlt,
                    trafVsFpm: getTrafficVerticalSpeedFpm(user),
                    callsign: user.callsign || user.name || user.id || "?"
                };
            }
        }

        return best;
    }

    // ==========================================
    // RA SENSE (climb vs descend)
    // ==========================================

    /**
     * Choose climb or descend RA.
     * Prefer moving away from traffic vertically; bias with own VS.
     */
    function chooseRaSense(threat) {
        const ownVs = getOwnVerticalSpeedFpm();
        const dAlt = threat.dAltFt; // traffic relative to us

        // Traffic well above → descend; well below → climb
        if (dAlt > 150) return "descend";
        if (dAlt < -150) return "climb";

        // Nearly co-altitude: use relative vertical rates
        const closingVs = ownVs - threat.trafVsFpm;
        // If we're already climbing through them, continue climb; else descend
        if (Math.abs(ownVs) > 400) {
            return ownVs > 0 ? "climb" : "descend";
        }

        // Default: slight preference based on residual dAlt
        return dAlt >= 0 ? "descend" : "climb";
    }

    function announce(alertId, statusText, soundName) {
        const now = Date.now();

        if (
            alertId === lastAlert &&
            now - lastAlertTime < SETTINGS.alertCooldownMs
        ) {
            // Refresh status text only
            setStatus(statusText);
            return;
        }

        lastAlert = alertId;
        lastAlertTime = now;
        setStatus(statusText);

        if (soundName) play(soundName);

        if (alertId !== "clear" && alertId !== "standby" && alertId !== "ground") {
            clearArmed = true;
        }
    }

    // ==========================================
    // TCAS SIMULATOR LOGIC
    // ==========================================

    function processTCAS() {
        if (SETTINGS.testRunning) return;

        if (!SETTINGS.enabled) {
            setStatus("TCAS DISABLED");
            return;
        }

        if (isOnGround()) {
            if (lastAlert !== "ground") {
                lastAlert = "ground";
                clearArmed = false;
            }
            setStatus("TCAS GROUND INHIBIT");
            return;
        }

        const agl = getOwnAglFt();
        if (agl != null && agl < SETTINGS.minAglFt) {
            setStatus("TCAS INHIBIT (LOW ALT)");
            return;
        }

        const threat = getThreatTraffic();

        if (!threat) {
            if (clearArmed) {
                announce("clear", "CLEAR OF CONFLICT", "clear");
                clearArmed = false;
            } else {
                setStatus("TCAS STANDBY");
                lastAlert = "standby";
            }
            return;
        }

        const { distance, absDAltFt, dAltFt } = threat;
        const rangeTxt =
            distance.toFixed(1) + " NM · Δalt " +
            Math.round(dAltFt) + " ft";

        // Outside TA volume
        if (
            distance > SETTINGS.taDistanceNM ||
            absDAltFt > SETTINGS.taAltitudeFt
        ) {
            if (clearArmed) {
                announce(
                    "clear",
                    "CLEAR OF CONFLICT · " + rangeTxt,
                    "clear"
                );
                clearArmed = false;
            } else {
                setStatus("TCAS STANDBY · " + rangeTxt);
                lastAlert = "standby";
            }
            return;
        }

        // Hard RA
        if (
            distance <= SETTINGS.hardRaDistanceNM &&
            absDAltFt <= SETTINGS.hardRaAltitudeFt
        ) {
            const sense = chooseRaSense(threat);
            if (sense === "climb") {
                announce(
                    "increaseClimb",
                    "RA: INCREASE CLIMB · " + rangeTxt,
                    "increaseClimb"
                );
            } else {
                announce(
                    "increaseDescend",
                    "RA: INCREASE DESCENT · " + rangeTxt,
                    "increaseDescend"
                );
            }
            return;
        }

        // Standard RA
        if (
            distance <= SETTINGS.raDistanceNM &&
            absDAltFt <= SETTINGS.raAltitudeFt
        ) {
            const sense = chooseRaSense(threat);
            const ownVs = getOwnVerticalSpeedFpm();

            // If already moving correctly with good rate → maintain / monitor
            if (sense === "climb" && ownVs > 1200) {
                announce(
                    "maintain",
                    "RA: MAINTAIN VS · " + rangeTxt,
                    "maintain"
                );
                return;
            }
            if (sense === "descend" && ownVs < -1200) {
                announce(
                    "maintain",
                    "RA: MAINTAIN VS · " + rangeTxt,
                    "maintain"
                );
                return;
            }

            if (sense === "climb") {
                announce(
                    "climb",
                    "RA: CLIMB · " + rangeTxt,
                    "climbNow"
                );
            } else {
                announce(
                    "descend",
                    "RA: DESCEND · " + rangeTxt,
                    "descend"
                );
            }
            return;
        }

        // TA only
        announce(
            "traffic",
            "TA: TRAFFIC · " + rangeTxt,
            "traffic"
        );
    }

    // ==========================================
    // USER INTERFACE
    // ==========================================

    const panel = document.createElement("div");

    panel.id = "geofs-tcas-panel";

    panel.style.cssText = `
        position: fixed;
        top: 120px;
        right: 30px;
        width: 280px;
        background: #101820;
        color: white;
        border: 2px solid #00aaff;
        border-radius: 10px;
        z-index: 999999;
        font-family: Arial, sans-serif;
        padding: 12px;
        display: none;
        box-shadow: 0 4px 15px rgba(0,0,0,.5);
    `;

    panel.innerHTML = `
        <div id="tcas-header" style="
            cursor: move;
            font-size: 17px;
            font-weight: bold;
            padding: 5px;
            margin-bottom: 10px;
            background: #172b3a;
            border-radius: 5px;
        ">
            GEOFS TCAS SYSTEM
            <span style="float:right;">✈</span>
        </div>

        <div id="tcas-status" style="
            background: #202d38;
            padding: 10px;
            border-radius: 5px;
            margin-bottom: 10px;
            font-weight: bold;
            font-size: 13px;
        ">
            TCAS INITIALIZING...
        </div>

        <button id="tcas-toggle" style="
            width:100%;
            padding:9px;
            margin-bottom:7px;
            cursor:pointer;
        ">DISABLE TCAS</button>

        <button id="tcas-test" style="
            width:100%;
            padding:9px;
            cursor:pointer;
        ">RUN TCAS TEST</button>

        <div style="
            font-size:10px;
            text-align:center;
            color:#aaa;
            margin-top:10px;
        ">
            SIMULATION ONLY · PRESS T TO TOGGLE<br>
            v2.7 · TA/RA by range + Δalt (ft)
        </div>
    `;

    document.body.appendChild(panel);

    const statusElement =
        panel.querySelector("#tcas-status");

    const toggleButton =
        panel.querySelector("#tcas-toggle");

    const testButton =
        panel.querySelector("#tcas-test");

    function setStatus(message) {
        statusElement.textContent = message;
    }

    toggleButton.addEventListener("click", () => {
        SETTINGS.enabled = !SETTINGS.enabled;

        toggleButton.textContent = SETTINGS.enabled
            ? "DISABLE TCAS"
            : "ENABLE TCAS";

        setStatus(
            SETTINGS.enabled
                ? "TCAS ENABLED"
                : "TCAS DISABLED"
        );

        lastAlert = "";
        clearArmed = false;
    });

    testButton.addEventListener("click", runTest);

    // ==========================================
    // MOVABLE PANEL
    // ==========================================

    const header = panel.querySelector("#tcas-header");

    let dragging = false;
    let dragOffsetX = 0;
    let dragOffsetY = 0;

    header.addEventListener("mousedown", event => {
        dragging = true;

        const rect = panel.getBoundingClientRect();

        dragOffsetX = event.clientX - rect.left;
        dragOffsetY = event.clientY - rect.top;

        panel.style.right = "auto";
    });

    document.addEventListener("mousemove", event => {
        if (!dragging) return;

        panel.style.left =
            (event.clientX - dragOffsetX) + "px";

        panel.style.top =
            (event.clientY - dragOffsetY) + "px";
    });

    document.addEventListener("mouseup", () => {
        dragging = false;
    });

    // ==========================================
    // T KEY TOGGLE
    // ==========================================

    document.addEventListener("keydown", event => {
        const target = event.target;

        const typing =
            target &&
            (
                target.tagName === "INPUT" ||
                target.tagName === "TEXTAREA" ||
                target.isContentEditable
            );

        if (
            event.key.toLowerCase() === "t" &&
            !typing &&
            !event.ctrlKey &&
            !event.altKey &&
            !event.metaKey
        ) {
            panel.style.display =
                panel.style.display === "none"
                    ? "block"
                    : "none";
        }
    });

    // ==========================================
    // STARTUP
    // ==========================================

    preloadAudio();

    setStatus("TCAS READY");

    setInterval(
        processTCAS,
        SETTINGS.updateInterval
    );

    console.log("[TCAS] GeoFS TCAS System v2.7 loaded.");

})();
