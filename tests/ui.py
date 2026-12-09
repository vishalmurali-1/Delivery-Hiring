# UI tests with a stubbed Supabase library (no network). Run: python3 tests/ui.py  (needs: pip install playwright; a local web server on :8765)
import json, sys
from playwright.sync_api import sync_playwright
BASE = "http://localhost:8765/"
UUID = "3f2a9c1e-8b7d-4c5a-9e11-0a1b2c3d4e5f"
STUB = """
window.__calls=[];window.__opts=[];
function _b(t){var b={};
 b.select=function(){return b};b.order=function(){return b};b.eq=function(){return b};
 b.range=function(a,z){return Promise.resolve(window.__range(a,z))};
 b.insert=function(p){window.__calls.push({t:t,insert:p});return Promise.resolve(window.__insertResult?window.__insertResult(p):{error:null})};
 b.update=function(p){return{eq:function(){return Promise.resolve(window.__updateResult?window.__updateResult(p):{error:null})}}};
 return b}
window.supabase={createClient:function(u,k,o){window.__opts.push(o||null);return{
 from:_b,
 auth:{getSession:function(){return Promise.resolve({data:{session:window.__nosession?null:{user:{email:'hr@x.com'}}}})},signOut:function(){window.__signedOut=true;return Promise.resolve({})},signInWithPassword:function(){return Promise.resolve({})}},
 functions:{invoke:function(n,o){return Promise.resolve(window.__invoke(o.body))}}}}};
"""
fails = []
def check(name, cond, extra=""):
    print(("PASS " if cond else "FAIL ") + name + ((" -> " + str(extra)) if (extra and not cond) else ""))
    if not cond: fails.append(name)

def page_for(b, init=""):
    ctx = b.new_context(); pg = ctx.new_page()
    pg.route("https://cdn.jsdelivr.net/**", lambda r: r.fulfill(status=200, content_type="application/javascript", body=STUB))
    pg.route(lambda u: not u.startswith(BASE) and not u.startswith("https://cdn.jsdelivr.net"), lambda r: r.abort())
    pg.on("pageerror", lambda e: check("no JS error", False, e))
    pg.add_init_script(init)
    return pg

def rider(b):
    pg = page_for(b)
    pg.goto(BASE + f"index.html?src=meta&ad={UUID}&ps=ig")
    pg.fill("#name", "Ravi K"); pg.fill("#phone", "+91 98765 43210")
    check("phone pasted with +91 is normalised to 10 digits", pg.input_value("#phone") == "9876543210", pg.input_value("#phone"))
    pg.fill("#pin", "695001"); pg.check("#cons"); pg.click("#sub"); pg.wait_for_selector(".box.ok")
    c = pg.evaluate("window.__calls[0].insert"); o = pg.evaluate("window.__opts[0]")
    check("Meta ad lead stored with source=instagram and ad_ref", c["source"] == "instagram" and c["ad_ref"] == UUID, c)
    check("rider form never reuses a recruiter session", o and o["auth"]["persistSession"] is False, o)
    check("payload has consent + phone", c["consent"] is True and c["phone"] == "9876543210")

    pg = page_for(b); pg.goto(BASE + "index.html?src=%3Cscript%3E&ad=notauuid&ps=zz")
    pg.fill("#name", "A"); pg.fill("#phone", "09876543210"); pg.fill("#pin", "695001"); pg.check("#cons"); pg.click("#sub"); pg.wait_for_selector(".box.ok")
    c = pg.evaluate("window.__calls[0].insert")
    check("hostile query params are sanitised", c["source"] == "script" and c["ad_ref"] is None and c["phone"] == "9876543210", c)

    pg = page_for(b); pg.goto(BASE + "index.html")
    pg.fill("#name", "Bot"); pg.fill("#phone", "9876543210"); pg.fill("#pin", "695001"); pg.check("#cons"); pg.evaluate("document.getElementById('hp').value='http://spam'"); pg.click("#sub")
    pg.wait_for_selector(".box.ok")
    check("honeypot: bot sees success but nothing is saved", pg.evaluate("window.__calls.length") == 0)

    pg = page_for(b, "window.__insertResult=function(){return{error:{code:'23505',message:'dup'}}}"); pg.goto(BASE + "index.html")
    pg.fill("#name", "A"); pg.fill("#phone", "9876543210"); pg.fill("#pin", "695001"); pg.check("#cons"); pg.click("#sub"); pg.wait_for_function("document.getElementById('err').textContent.length>0")
    check("duplicate number shows the friendly message and re-enables the button", "ഇതിനകം" in pg.inner_text("#err") and pg.is_enabled("#sub"), pg.inner_text("#err"))

def admin(b):
    init = """
    function row(i){return{id:'id'+i,created_at:new Date(Date.now()-i*1000).toISOString(),name:'Rider '+i,phone:'98765'+String(10000+i),district:'Kollam',pincode:'691001',age:25,bike:'Petrol bike',licence:'Yes, I have one',experience:'Fresher',shift:'Full time',job_type:'Any',status:'New',ad_ref:i==0?'x':null}}
    window.__range=function(a,z){var n=a===0?1000:(a===1000?5:0),r=[];for(var i=0;i<n;i++)r.push(row(a+i));return{data:r,error:null}};
    window.__updateResult=function(){return{error:{message:'permission denied'}}};
    """
    pg = page_for(b, init); pg.goto(BASE + "admin.html"); pg.wait_for_selector("button.tab")
    check("admin loads ALL pages (1005, not 1000)", pg.inner_text("button.tab[data-s=All]").strip() == "All 1005", pg.inner_text("button.tab[data-s=All]"))
    check("Meta-ad leads are marked", "Meta ad" in pg.inner_text("#list"))
    pg.select_option("select[data-id=id0]", "Called")
    pg.wait_for_selector("#list p.err")
    check("failed save is shown and the dropdown reverts", "nothing was changed" in pg.inner_text("#list p.err") and pg.input_value("select[data-id=id0]") == "New")
    pg = page_for(b, "window.__range=function(){return{data:null,error:{code:'PGRST301',message:'JWT expired'}}}"); pg.goto(BASE + "admin.html")
    pg.wait_for_function("window.__signedOut===true")
    check("expired session signs out and shows the login form", pg.is_visible("#login"))

def ads(b):
    init = """
    window.__creates=[];
    window.__invoke=function(body){
      if(body.action==='status')return{data:{configured:true,ok:true,account:{name:'Acct',currency:'INR'},page:{name:'My Page'},warnings:[],limits:{minDaily:100,maxDaily:1000,maxTotal:10000,maxActive:3000}}};
      if(body.action==='list')return{data:{ads:window.__ads||[]}};
      if(body.action==='refresh')return{data:{ads:[],errors:[]}};
      if(body.action==='create'){window.__creates.push(body);var n=window.__creates.length;
        if(n===1)return{error:{name:'FunctionsFetchError',message:'Failed to fetch',context:{}}};
        if(n===2)return{error:{name:'FunctionsHttpError',message:'x',context:{status:400,json:function(){return Promise.resolve({error:'Invalid input',fields:{headline:'Headline must be 3 to 40 characters.'}})}}}};
        return{data:{ad:{id:'a1'},duplicate:false}}}
      return{data:{}}};
    window.__ads=[{id:'a1',name:'Delivery riders – All Kerala',status:'active',meta_status:'ACTIVE',districts:[],daily_budget_inr:300,days:7,headline:'Riders <b>wanted</b>',end_at:new Date(Date.now()+864e5).toISOString(),impressions:1200,clicks:45,spend_inr:300,applicants:6,meta_ad_id:'A1',last_error:null}];
    window.confirm=function(){return window.__confirm!==false};
    """
    pg = page_for(b, init); pg.goto(BASE + "ads.html"); pg.wait_for_selector("#conn .good")
    check("shows connected account and enables the form", "Acct" in pg.inner_text("#conn") and pg.is_enabled("#go"))
    t = pg.inner_text("#ads")
    check("ad card shows metrics and cost per applicant (₹300/6 = ₹50)", "₹50" in t and "1,200" in t and "3.8%" in t, t)
    check("ad text is escaped (no HTML injection)", "<b>wanted</b>" in pg.inner_text("#ads"))
    pg.fill("#bud", "50"); pg.fill("#hl", "Bike riders wanted"); pg.fill("#tx", "Weekly pay. Own bike and licence needed."); pg.click("#design"); pg.wait_for_timeout(300); pg.click("#go")
    check("client blocks a budget below the minimum (no request sent)", "from ₹100" in pg.inner_text("#err") and pg.evaluate("__creates.length") == 0, pg.inner_text("#err"))
    pg.fill("#bud", "300"); pg.fill("#hl", "Bike riders wanted – All Kerala"); pg.click("#go"); pg.wait_for_function("document.getElementById('go').textContent==='Create ad'")
    b1 = pg.evaluate("__creates[0]")
    check("create payload: all Kerala, paused, JPEG image", b1["allKerala"] is True and b1["districts"] == [] and b1["mode"] == "paused" and b1["imageB64"].startswith("/9j/") and b1["dailyBudget"] == 300 and b1["days"] == 7, {k: v for k, v in b1.items() if k != "imageB64"})
    check("network drop shows the safe-retry message", "will not create a duplicate" in pg.inner_text("#err"), pg.inner_text("#err"))
    pg.click("#go"); pg.wait_for_function("__creates.length===2 && document.getElementById('go').textContent==='Create ad'")
    b2 = pg.evaluate("__creates[1]")
    check("retry after a dropped connection reuses the SAME request id", b1["reqId"] == b2["reqId"])
    check("server validation message is shown", "Headline must be" in pg.inner_text("#err"))
    pg.uncheck("#all"); pg.check(".dc[value=Kollam]"); pg.check("input[name=mode][value=live]"); pg.evaluate("window.__confirm=false"); pg.click("#go"); pg.wait_for_timeout(300)
    check("declining the 'start now' confirmation sends nothing", pg.evaluate("__creates.length") == 2)
    pg.evaluate("window.__confirm=true"); pg.click("#go"); pg.wait_for_function("__creates.length===3 && document.getElementById('go').textContent==='Create ad'")
    b3 = pg.evaluate("__creates[2]")
    check("after a real server answer a NEW request id is used", b3["reqId"] != b2["reqId"])
    check("district pick sent, live mode sent", b3["districts"] == ["Kollam"] and b3["allKerala"] is False and b3["mode"] == "live", b3["districts"])
    pg = page_for(b, "window.__nosession=true"); pg.goto(BASE + "ads.html"); pg.wait_for_selector("#gate:not([hidden])")
    check("signed-out visitors only see 'sign in first'", pg.is_hidden("#app"))
    pg = page_for(b, "window.__invoke=function(b){return b.action==='status'?{data:{configured:false,missing:['META_ACCESS_TOKEN','SITE_URL']}}:{data:{ads:[]}}}"); pg.goto(BASE + "ads.html"); pg.wait_for_selector("#conn .bad")
    check("not-configured state lists what is missing and keeps the form disabled", "META_ACCESS_TOKEN" in pg.inner_text("#conn") and pg.is_disabled("#go"))

with sync_playwright() as p:
    b = p.chromium.launch()
    for fn in (rider, admin, ads): fn(b)
    b.close()
print("\nFAILED: %d" % len(fails) if fails else "\nALL UI CHECKS PASSED"); sys.exit(1 if fails else 0)
