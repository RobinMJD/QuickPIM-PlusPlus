// Use the same isolated extension fixtures and assertions in either browser.
export const extensionChannel = process.env.QUICKPIM_TEST_BROWSER === "msedge" ? "msedge" : "chromium";
