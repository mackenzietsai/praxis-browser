// Praxis Browser — Hardened Engine Baseline (config/user.js)
// Applied to dev-profile and finished installations on macOS & Fedora Linux.

// 1. Enable Safari-clean userChrome.css / userContent.css
user_pref("toolkit.legacyUserProfileCustomizations.stylesheets", true);

// 2. Deterministic Hibernation Control (hand 100% control to Praxis Core)
user_pref("browser.tabs.unloadOnLowMemory", false);
user_pref("browser.sessionstore.restore_on_demand", true);
user_pref("browser.sessionstore.restore_pinned_tabs_on_demand", true);
user_pref("browser.startup.page", 3);
user_pref("browser.tabs.warnOnClose", false);
user_pref("browser.tabs.closeWindowWithLastTab", false);
user_pref("browser.tabs.splitview.enabled", true);

// 3. WebDriver BiDi Agent Bridge (clean, zero preference mutation)
user_pref("remote.active-protocols", 1);
user_pref("remote.prefs.recommended", false);

// 4. Hardware Acceleration (Metal/VideoToolbox on macOS, WebRender/VA-API on Linux)
user_pref("gfx.webrender.all", true);
user_pref("media.hardware-video-decoding.enabled", true);

// 5. Strip Telemetry, Terms-of-Use Modal, Pocket & Sponsored Clutter
user_pref("datareporting.healthreport.uploadEnabled", false);
user_pref("datareporting.policy.dataSubmissionEnabled", false);
user_pref("datareporting.policy.firstRunURL", "");
user_pref("termsofuse.acceptedVersion", 99);
user_pref("termsofuse.bypassNotification", true);
user_pref("toolkit.telemetry.enabled", false);
user_pref("toolkit.telemetry.unified", false);
user_pref("toolkit.telemetry.archive.enabled", false);
user_pref("extensions.pocket.enabled", false);
user_pref("browser.newtabpage.activity-stream.feeds.section.topstories", false);
user_pref("browser.newtabpage.activity-stream.showSponsored", false);
user_pref("browser.newtabpage.activity-stream.showSponsoredTopSites", false);
user_pref("browser.discovery.enabled", false);
user_pref("browser.newtabpage.activity-stream.asrouter.userprefs.cfr.addons", false);
user_pref("browser.newtabpage.activity-stream.asrouter.userprefs.cfr.features", false);
user_pref("browser.aboutwelcome.enabled", false);
user_pref("browser.shell.checkDefaultBrowser", false);

// 6. Native Firefox Sync for Praxis Tab Groups state & policy
user_pref("services.sync.prefs.sync.praxis.tabgroups.syncState", true);
user_pref("services.sync.prefs.sync.praxis.tabgroups.policy", true);

// 7. Allow Bitwarden Passkeys & extensions on accounts.firefox.com (keep AMO store protected)
user_pref("extensions.webextensions.restrictedDomains", "addons.cdn.mozilla.net,addons.mozilla.org,discovery.addons.mozilla.org");

// 8. Consistent Unified Search Engine Picker across macOS and Linux
user_pref("browser.urlbar.scotchBonnet.enableOverride", true);
user_pref("browser.urlbar.unifiedSearchButton.always", true);
user_pref("browser.newtabpage.activity-stream.showWeather", false);
user_pref("browser.newtabpage.activity-stream.nova.enabled", false);

// 9. Clean Sidebar Defaults
user_pref("sidebar.revamp", false);
user_pref("sidebar.position_start", true);
user_pref("browser.compactmode.show", true);
user_pref("browser.uidensity", 1);
