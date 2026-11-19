import { describe, expect, it } from "vitest";
import {
  buildPolicy,
  classifyAddress,
  formatAddress,
  inspectPingUrl,
  isAddressAllowed,
  isPublicLookingHostname,
  NO_ALLOWLIST,
  normalizeAddress,
  parseAllowlistEntry,
  parseIPv6,
} from "./network-guard.ts";

describe("classifyAddress", () => {
  it.each([
    ["8.8.8.8", "public"],
    ["93.184.216.34", "public"],
    ["1.1.1.1", "public"],
    ["172.15.255.255", "public"],
    ["172.32.0.1", "public"],
    ["100.63.255.255", "public"],
    ["100.128.0.1", "public"],
    ["2606:4700:4700::1111", "public"],
    ["2a00:1450:4001:81b::200e", "public"],
    // loopback, private, CGNAT, special purpose: only through the allowlist
    ["127.0.0.1", "private"],
    ["127.255.255.254", "private"],
    ["10.0.0.1", "private"],
    ["172.16.0.1", "private"],
    ["172.31.255.255", "private"],
    ["192.168.1.1", "private"],
    ["100.64.0.1", "private"],
    ["100.127.255.255", "private"],
    ["192.0.0.8", "private"],
    ["198.18.0.1", "private"],
    ["198.19.255.255", "private"],
    ["198.51.100.7", "private"],
    ["203.0.113.9", "private"],
    ["::1", "private"],
    ["fc00::1", "private"],
    ["fd12:3456:789a::1", "private"],
    ["2001:db8::1", "private"],
    ["fec0::1", "private"],
    ["2001::1", "private"],
    // never allowed
    ["0.0.0.0", "blocked"],
    ["0.1.2.3", "blocked"],
    ["169.254.169.254", "blocked"],
    ["169.254.0.1", "blocked"],
    ["224.0.0.1", "blocked"],
    ["239.255.255.250", "blocked"],
    ["240.0.0.1", "blocked"],
    ["255.255.255.255", "blocked"],
    ["::", "blocked"],
    ["fe80::1", "blocked"],
    ["febf::1", "blocked"],
    ["ff02::1", "blocked"],
    ["ff00::", "blocked"],
  ])("%s is %s", (address, expected) => {
    expect(classifyAddress(address)).toBe(expected);
  });

  it("judges IPv6 forms that embed IPv4 by the embedded address", () => {
    expect(classifyAddress("::ffff:127.0.0.1")).toBe("private");
    expect(classifyAddress("::ffff:7f00:1")).toBe("private");
    expect(classifyAddress("::ffff:10.1.2.3")).toBe("private");
    expect(classifyAddress("::ffff:a9fe:a9fe")).toBe("blocked"); // 169.254.169.254
    expect(classifyAddress("::ffff:169.254.169.254")).toBe("blocked");
    expect(classifyAddress("0:0:0:0:0:ffff:c0a8:101")).toBe("private");
    expect(classifyAddress("::ffff:0.0.0.0")).toBe("blocked");
    expect(classifyAddress("::ffff:8.8.8.8")).toBe("public");
    // IPv4-compatible (deprecated) and IPv4-translated
    expect(classifyAddress("::127.0.0.1")).toBe("private");
    expect(classifyAddress("::a9fe:a9fe")).toBe("blocked");
    expect(classifyAddress("::8.8.8.8")).toBe("public");
    expect(classifyAddress("::ffff:0:127.0.0.1")).toBe("private");
    // NAT64 and 6to4 carry an IPv4 address too
    expect(classifyAddress("64:ff9b::7f00:1")).toBe("private");
    expect(classifyAddress("64:ff9b::a9fe:a9fe")).toBe("blocked");
    expect(classifyAddress("64:ff9b::808:808")).toBe("public");
    expect(classifyAddress("2002:7f00:1::")).toBe("private");
    expect(classifyAddress("2002:a00:1::1")).toBe("private");
    expect(classifyAddress("2002:808:808::1")).toBe("public");
  });

  it("treats anything that is not an IP address as blocked", () => {
    for (const text of ["", "localhost", "1.2.3", "300.1.1.1", "01.2.3.4", "1.2.3.4.5", "::g"]) {
      expect(classifyAddress(text)).toBe("blocked");
    }
  });

  it("normalizes embedded forms and keeps genuine IPv6", () => {
    expect(normalizeAddress("::ffff:192.168.1.1")).toEqual({ family: 4, bytes: [192, 168, 1, 1] });
    expect(normalizeAddress("2606:4700::1")?.family).toBe(6);
    expect(parseIPv6("1::2:3")).toEqual([0, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 2, 0, 3]);
    expect(formatAddress({ family: 6, bytes: parseIPv6("fd00:0:0:0:0:0:0:1") ?? [] })).toBe(
      "fd00::1",
    );
  });
});

describe("parseAllowlistEntry", () => {
  it("accepts host names, normalized", () => {
    expect(parseAllowlistEntry(" Healthchecks.Home.Lan. ")).toEqual({
      ok: true,
      kind: "host",
      value: "healthchecks.home.lan",
    });
    expect(parseAllowlistEntry("hc")).toEqual({ ok: true, kind: "host", value: "hc" });
    expect(parseAllowlistEntry("bücher.example")).toMatchObject({ kind: "host" });
  });

  it("accepts addresses and CIDR ranges, normalized", () => {
    expect(parseAllowlistEntry("192.168.1.20")).toMatchObject({
      kind: "network",
      value: "192.168.1.20/32",
    });
    expect(parseAllowlistEntry("192.168.1.77/24")).toMatchObject({
      kind: "network",
      value: "192.168.1.0/24",
    });
    expect(parseAllowlistEntry("10.0.0.0/8")).toMatchObject({ value: "10.0.0.0/8" });
    expect(parseAllowlistEntry("100.64.0.0/10")).toMatchObject({ value: "100.64.0.0/10" });
    expect(parseAllowlistEntry("FD00:0:0:0:0:0:0:5")).toMatchObject({ value: "fd00::5/128" });
    expect(parseAllowlistEntry("fd00::/8")).toMatchObject({ value: "fd00::/8" });
    expect(parseAllowlistEntry("127.0.0.1")).toMatchObject({ value: "127.0.0.1/32" });
  });

  it("rejects ranges that contain public or never-allowed addresses", () => {
    for (const entry of [
      "0.0.0.0/0",
      "10.0.0.0/7", // runs into 11.x
      "192.0.0.0/8",
      "172.0.0.0/8",
      "8.8.8.8",
      "93.184.216.34/32",
      "169.254.169.254",
      "169.254.0.0/16",
      "224.0.0.0/4",
      "255.255.255.255",
      "0.0.0.0",
      "2000::/3",
      "2606:4700::/32",
      "fe80::/10",
      "ff00::/8",
      "fc00::/6",
    ]) {
      expect(parseAllowlistEntry(entry), entry).toEqual({ ok: false, error: "too_broad" });
    }
  });

  it("rejects IPv6 notations of IPv4 addresses (use the IPv4 form)", () => {
    for (const entry of [
      "::ffff:192.168.1.1",
      "::ffff:0:0/96",
      "::127.0.0.1",
      "::",
      "::/0",
      "2002::/16",
    ]) {
      expect(parseAllowlistEntry(entry).ok, entry).toBe(false);
    }
    expect(parseAllowlistEntry("::ffff:192.168.1.1")).toEqual({
      ok: false,
      error: "use_ipv4_form",
    });
  });

  it("rejects everything that is neither a host name nor an address", () => {
    for (const entry of [
      "",
      "   ",
      "*.example.com",
      "https://hc.example.com",
      "hc.example.com/ping",
      "hc.example.com:8000",
      "user@hc.example.com",
      "hc example",
      "[fd00::1]",
      "192.168.1.0/33",
      "192.168.1.0/-1",
      "192.168.1.0/x",
      "192.168.1.0/24/1",
      "fd00::/129",
      "127.1",
      "0x7f.1",
      "2130706433",
      "010.0.0.1",
      "192.168.1",
      "a".repeat(300),
      "-bad.example.com",
    ]) {
      expect(parseAllowlistEntry(entry).ok, entry).toBe(false);
    }
  });
});

describe("isAddressAllowed", () => {
  const policy = buildPolicy([
    { kind: "network", value: "192.168.1.0/24" },
    { kind: "network", value: "fd00::/8" },
    { kind: "host", value: "hc.lan" },
  ]);

  it("always allows public addresses and never blocked ones", () => {
    expect(isAddressAllowed("8.8.8.8", NO_ALLOWLIST, false)).toBe(true);
    expect(isAddressAllowed("2606:4700::1", NO_ALLOWLIST, false)).toBe(true);
    for (const blocked of ["169.254.169.254", "0.0.0.0", "224.0.0.1", "fe80::1", "::"]) {
      expect(isAddressAllowed(blocked, policy, true), blocked).toBe(false);
    }
  });

  it("allows private addresses inside an allowed network only", () => {
    expect(isAddressAllowed("192.168.1.20", policy, false)).toBe(true);
    expect(isAddressAllowed("192.168.2.20", policy, false)).toBe(false);
    expect(isAddressAllowed("10.0.0.1", policy, false)).toBe(false);
    expect(isAddressAllowed("127.0.0.1", policy, false)).toBe(false);
    expect(isAddressAllowed("fd12::1", policy, false)).toBe(true);
    expect(isAddressAllowed("fc00::1", policy, false)).toBe(false);
    expect(isAddressAllowed("not an ip", policy, true)).toBe(false);
  });

  it("matches IPv4-mapped IPv6 against IPv4 ranges", () => {
    expect(isAddressAllowed("::ffff:192.168.1.20", policy, false)).toBe(true);
    expect(isAddressAllowed("::ffff:c0a8:0114", policy, false)).toBe(true);
    expect(isAddressAllowed("::ffff:192.168.2.20", policy, false)).toBe(false);
  });

  it("lets an allowed host name reach any private address", () => {
    expect(isAddressAllowed("10.9.8.7", policy, true)).toBe(true);
    expect(isAddressAllowed("127.0.0.1", policy, true)).toBe(true);
    expect(isAddressAllowed("10.9.8.7", policy, false)).toBe(false);
  });

  it("ignores rows it cannot read instead of widening the policy", () => {
    const broken = buildPolicy([
      { kind: "network", value: "0.0.0.0/0" },
      { kind: "network", value: "garbage!" },
      { kind: "host", value: "*" },
    ]);
    expect(broken.networks).toEqual([]);
    expect(broken.hosts.size).toBe(0);
  });
});

describe("isPublicLookingHostname", () => {
  it("accepts ordinary public names", () => {
    for (const host of ["hc-ping.com", "healthchecks.example.com", "xn--bcher-kva.example.org"]) {
      expect(isPublicLookingHostname(host), host).toBe(true);
    }
  });

  it("rejects single labels, reserved suffixes and number-like names", () => {
    for (const host of [
      "localhost",
      "updater",
      "db",
      "foo.localhost",
      "printer.local",
      "nas.lan",
      "x.internal",
      "router.home.arpa",
      "1.0.0.127.in-addr.arpa",
      "a.test",
      "a.example",
      "host.corp",
      "host.localdomain",
      "foo.0x7f",
      "foo.123",
      "",
    ]) {
      expect(isPublicLookingHostname(host), host).toBe(false);
    }
  });
});

describe("inspectPingUrl", () => {
  const ok = (url: string, policy = NO_ALLOWLIST) => inspectPingUrl(url, policy).kind;

  it("accepts public http(s) URLs", () => {
    expect(ok("https://hc-ping.com/abc")).toBe("ok");
    expect(ok("http://hc.example.com:8000/ping/key/slug")).toBe("ok");
    expect(ok("https://8.8.8.8/ping/abc")).toBe("ok");
    expect(ok("https://[2606:4700:4700::1111]/abc")).toBe("ok");
    expect(ok("https://HC-PING.com./abc")).toBe("ok");
  });

  it("rejects other schemes, credentials and garbage as invalid", () => {
    for (const url of [
      "ftp://hc.example.com/x",
      "file:///etc/passwd",
      "gopher://hc.example.com",
      "javascript:alert(1)",
      "nonsense",
      "",
      "https://user:pw@hc.example.com/x",
      "https://hc-ping.com@evil.example.com:x/",
      "https://1.2.3.4.5/",
    ]) {
      expect(ok(url), url).toBe("invalid");
    }
  });

  it("rejects private, loopback, link-local and other literals", () => {
    for (const url of [
      "http://127.0.0.1/",
      "http://127.0.0.1:8080/ping/x",
      "http://10.0.0.5/ping",
      "http://192.168.1.1/",
      "http://172.16.0.1/",
      "http://100.64.0.1/",
      "http://169.254.169.254/latest/meta-data/",
      "http://0.0.0.0/",
      "http://224.0.0.1/",
      "http://255.255.255.255/",
      "http://[::1]/",
      "http://[::]/",
      "http://[fe80::1]/",
      "http://[fd00::1]/",
      "http://[ff02::1]/",
      "http://[::ffff:127.0.0.1]/",
      "http://[::ffff:7f00:1]/",
      "http://[::ffff:169.254.169.254]/",
      "http://[::127.0.0.1]/",
      "http://[64:ff9b::7f00:1]/",
      "http://[2002:7f00:1::]/",
      "http://[0:0:0:0:0:ffff:a00:1]/",
    ]) {
      expect(ok(url), url).toBe("rejected");
    }
  });

  it("rejects numeric, octal and hex IPv4 shorthand", () => {
    for (const url of [
      "http://2130706433/", // 127.0.0.1 as one number
      "http://017700000001/", // octal
      "http://0x7f000001/",
      "http://0x7f.0.0.1/",
      "http://0177.0.0.1/",
      "http://127.1/",
      "http://127.0.1/",
      "http://0/",
      "http://0.0.0.0./",
      "http://3232235777/", // 192.168.1.1
      "http://0xc0a80101/",
      "http://0300.0250.01.01/",
      "http://2852039166/", // 169.254.169.254
      "http://0xA9.0xFE.0xA9.0xFE/",
      "http://127.0.0.1./",
    ]) {
      expect(ok(url), url).toBe("rejected");
    }
  });

  it("rejects single-label and reserved host names", () => {
    for (const url of [
      "http://localhost/",
      "http://localhost:3000/api/health",
      "http://localhost./",
      "http://updater:8080/",
      "http://db/",
      "http://healthchecks:8000/ping/abc",
      "http://printer.local/",
      "http://nas.lan/",
      "http://a.localhost/",
      "http://metadata.google.internal/",
    ]) {
      expect(ok(url), url).toBe("rejected");
    }
  });

  it("lets the allowlist through, but only what it names", () => {
    const policy = buildPolicy([
      { kind: "host", value: "hc" },
      { kind: "host", value: "hc.home.lan" },
      { kind: "network", value: "192.168.1.20/32" },
      { kind: "network", value: "fd00::/8" },
    ]);
    expect(ok("http://hc:8000/ping/abc", policy)).toBe("ok");
    expect(ok("http://HC.home.lan/ping/abc", policy)).toBe("ok");
    expect(ok("http://192.168.1.20:8000/ping/abc", policy)).toBe("ok");
    expect(ok("http://[fd00::5]/ping/abc", policy)).toBe("ok");
    expect(ok("http://192.168.1.21/", policy)).toBe("rejected");
    expect(ok("http://127.0.0.1/", policy)).toBe("rejected");
    expect(ok("http://other.home.lan/", policy)).toBe("rejected");
    expect(ok("http://updater:8080/", policy)).toBe("rejected");
    // An allowed network does not unlock single-label host names.
    expect(ok("http://db/", policy)).toBe("rejected");
    // Allowing a name does not allow credentials in front of it.
    expect(ok("http://user@hc/", policy)).toBe("invalid");
  });

  it("never lets the allowlist through to blocked addresses", () => {
    const policy = buildPolicy([{ kind: "host", value: "169.254.169.254" }]);
    expect(ok("http://169.254.169.254/", policy)).toBe("rejected");
  });
});
