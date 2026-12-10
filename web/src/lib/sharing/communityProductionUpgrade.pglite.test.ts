import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import { supabasePlatform } from "../sync/supabasePlatform.testing";

it("rehearses the exact deployed migration inventory followed by outstanding migrations, preserving rejected rows", async () => {
  const db = await supabasePlatform();
  const dir = fileURLToPath(new URL("../../../../supabase/migrations/", import.meta.url));
  const files = readdirSync(dir).filter(f => f.endsWith(".sql")).sort();
  // Production inventory read from Supabase on 2026-12-09: 56 versions.
  const baseline = files.filter(f => f.slice(0,14) <= "20261109070000" || f.startsWith("20261122002007"));
  const pending = files.filter(f => !baseline.includes(f));
  expect(baseline).toHaveLength(56);
  expect(pending).toHaveLength(13);
  const owner = "11111111-1111-4111-8111-111111111111";
  const learner = "22222222-2222-4222-8222-222222222222";
  const reviewer = "33333333-3333-4333-8333-333333333333";
  async function as<T = Record<string,unknown>>(who:string, sql:string, params:unknown[] = []) {
    await db.exec("reset role");
    await db.query("select set_config('request.jwt.claim.sub',$1,false)",[who]);
    await db.exec("set role authenticated");
    try { return (await db.query<T>(sql,params)).rows; } finally { await db.exec("reset role"); }
  }
  const snapshot = (n:number, title:string) => ({
    shareFormatVersion:1, title, tags:["upgrade-fixture"],
    orderedQuestionIds:Array.from({length:n},(_,i)=>"fixture-"+i),
    questions:Array.from({length:n},(_,i)=>({id:"fixture-"+i,stem:"Synthetic question "+i, options:[{key:"A",text:"First"},{key:"B",text:"Second"}],correctKey:"A",explanation:"Synthetic explanation for testing persistence only.",tags:[]})),
    createdAt:"2026-12-09T00:00:00Z",copyrightNotice:"Synthetic test material only"
  });
  try {
    for(const f of baseline) await db.exec(readFileSync(dir+f,"utf8"));
    console.log("R588 production baseline",baseline.length,baseline.at(-1));
    await db.query("insert into auth.users(id,email) values($1,'owner@example.test'),($2,'learner@example.test'),($3,'reviewer@example.test')",[owner,learner,reviewer]);
    await db.query("insert into public.academic_reviewers(user_id) values($1),($2)",[owner,reviewer]);
    for(const n of [20,15]) {
      const s=snapshot(n,"Historical fixture "+n);
      const args=["historical-"+n,JSON.stringify(s),"Fixture author",true,true];
      const [{id}]=await as<{id:string}>(owner,"select public.submit_question_set_library($1,$2::jsonb,$3,$4,$5) id",args);
      await as(owner,"select public.review_question_set_library($1,false,'Fixture rejected for missing source evidence',$2::jsonb,1::bigint)",[id,JSON.stringify(s)]);
    }
    const read=async()=> (await db.query("select to_jsonb(e) row from public.question_set_library_entries e order by title")).rows;
    const before=await read();
    expect(before).toHaveLength(2);
    console.log("R588 baseline rows",before.map((v:any)=>({count:v.row.question_count,status:v.row.status,revision:v.row.review_revision,epoch:v.row.publication_epoch,self:v.row.owner_id===v.row.reviewed_by})));
    for(const v of before as any[]) expect(v.row).toMatchObject({status:"rejected",review_revision:2,publication_epoch:0,reviewed_by:owner});
    for(const f of pending) {
      console.log("R588 applying",f);
      await db.exec(readFileSync(dir+f,"utf8"));
    }
    expect(await read()).toEqual(before);
    expect(await as(learner,"select id from public.list_question_set_library('',0)")).toEqual([]);
    for(const v of before as any[]) {
      await expect(as(learner,"select public.get_question_set_library($1)",[v.row.id])).rejects.toThrow(/unavailable/i);
      await expect(as(learner,"select public.authorize_question_set_library_import($1,2::bigint,$2::jsonb)",[v.row.id,JSON.stringify(v.row.snapshot_payload)])).rejects.toThrow();
    }
    // Exact RPC path: an uncited resubmission may not advance to a visible publication.
    const s=snapshot(20,"Historical fixture 20 revised");
    const [{id}]=await as<{id:string}>(owner,"select public.submit_question_set_library($1,$2::jsonb,$3,$4,$5) id",["historical-20",JSON.stringify(s),"Fixture author",true,true]);
    const [pendingRow] = await db.query("select status,review_revision from public.question_set_library_entries where id=$1",[id]).then(r=>r.rows);
    expect(pendingRow).toMatchObject({status:"pending",review_revision:3});
    console.log("R588 migration preservation passed");
    let failure: unknown;
    try { await as(reviewer,"select public.review_question_set_library($1,true,'Fixture review without real source evidence',$2::jsonb,3::bigint)",[id,JSON.stringify(s)]); } catch (e) { failure=e; }
    const [afterReview] = await db.query("select status,review_revision,publication_epoch from public.question_set_library_entries where id=$1",[id]).then(r=>r.rows);
    const visible=await as(learner,"select id from public.list_question_set_library('Historical fixture 20 revised',0)");
    console.log("R588 source evidence probe",{failure:String(failure),afterReview,learnerVisible:visible.length});
    expect(afterReview).toMatchObject({status:"pending",review_revision:3,publication_epoch:0});
    expect(String(failure)).toMatch(/requires a source citation for every question/i);
    // A rejection must remain available without citations.
    await as(reviewer,"select public.review_question_set_library($1,false,'Fixture returned for missing citations',$2::jsonb,3::bigint)",[id,JSON.stringify(s)]);
    // Positive control and privacy control: distinct new synthetic sets, no real source claims.
    for(const [name,citation,allowed] of [["blank"," \t\n",false],["private","file:///private/fixture.pdf",false],["public","Synthetic test source identifier",true]] as const) {
      const fixture=snapshot(2,"Fixture citation "+name);
      const cited={...fixture,questions:fixture.questions.map(q=>({...q,citation}))};
      if(name==="private") {
        await expect(as(owner,"select public.submit_question_set_library($1,$2::jsonb,$3,$4,$5) id",["r587-"+name,JSON.stringify(cited),"Fixture author",true,true])).rejects.toThrow(/citation/i);
        continue;
      }
      const [{id:cid}]=await as<{id:string}>(owner,"select public.submit_question_set_library($1,$2::jsonb,$3,$4,$5) id",["r587-"+name,JSON.stringify(cited),"Fixture author",true,true]);
      const decision=()=>as(reviewer,"select public.review_question_set_library($1,true,'Synthetic fixture decision only',$2::jsonb,1::bigint)",[cid,JSON.stringify(cited)]);
      if(!allowed) { await expect(decision()).rejects.toThrow(/requires a source citation/i); continue; }
      await expect(as(owner,"select public.review_question_set_library($1,true,'Synthetic self review must fail',$2::jsonb,1::bigint)",[cid,JSON.stringify(cited)])).rejects.toThrow(/independent academic reviewer/i);
      await decision();
      const found=await as<{id:string}>(learner,"select id from public.list_question_set_library($1,0)",[cited.title]);
      expect(found.map(r=>r.id)).toContain(cid);
      await expect(as(learner,"select public.authorize_question_set_library_import($1,2::bigint,$2::jsonb)",[cid,JSON.stringify(cited)])).resolves.toBeDefined();
    }
    expect(await as(learner,"select id from public.list_question_set_library('Historical fixture',0)")).toEqual([]);
    console.log("R588 upgrade, negative and positive control verified");
  } finally { await db.close(); }
},120000);
