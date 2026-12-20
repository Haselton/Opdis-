<?php
// SPDX-License-Identifier: MIT
// Music queue for the OPDIS trusted pool. No commands, file paths or destinations are accepted from workers.
namespace HMG\OPDIS\Music;
defined('ABSPATH') || exit;
const VERSION = 'music-1';
const PART = 196608;
const TTL = 3600;
const LEASE = 90;
const FRESH = 55;
const LIMIT = 8;

class PoolFault extends \RuntimeException {}
function reject($reason, $status = 400) { throw new PoolFault($reason, $status); }
function table($id) {
    global $wpdb;
    return $wpdb->prefix . 'opdis_music_' . $id;
}
function execute($query) {
    global $wpdb;
    $changed = $wpdb->query($query);
    if ($changed === false) reject('busy', 503);
    return $changed;
}
function install() {
    global $wpdb;
    if (get_option('hmg_opdis_music_schema', '') === VERSION) return;
    $suffix = ' ENGINE=InnoDB ' . $wpdb->get_charset_collate();
    execute('CREATE TABLE IF NOT EXISTS '.table('nodes')." (
        node varchar(16) NOT NULL PRIMARY KEY, auth char(64) NOT NULL,
        seen bigint unsigned NOT NULL DEFAULT 0, created bigint unsigned NOT NULL
    )".$suffix);
    execute('CREATE TABLE IF NOT EXISTS '.table('jobs')." (
        id char(64) NOT NULL PRIMARY KEY, visitor char(64) NOT NULL,
        state varchar(16) NOT NULL, brief text NOT NULL, created bigint unsigned NOT NULL,
        worker varchar(16) NOT NULL DEFAULT '', lease_hash char(64) NOT NULL DEFAULT '',
        until_ts bigint unsigned NOT NULL DEFAULT 0, attempts int unsigned NOT NULL DEFAULT 0,
        duration int unsigned NOT NULL, chunks int unsigned NOT NULL DEFAULT 0,
        KEY by_lease (lease_hash), KEY by_time (created), KEY by_state (state)
    )".$suffix);
    execute('CREATE TABLE IF NOT EXISTS '.table('audio')." (
        job char(64) NOT NULL, seq int unsigned NOT NULL, part mediumtext CHARACTER SET ascii NOT NULL,
        PRIMARY KEY (job, seq)
    )".$suffix);
    execute("INSERT IGNORE INTO ".table('nodes')." (node,auth,seen,created) VALUES ('pool','',0,0)");
    update_option('hmg_opdis_music_schema', VERSION, false);
}
function locked($fn) {
    global $wpdb;
    execute('START TRANSACTION');
    try {
        if ($wpdb->get_var("SELECT node FROM ".table('nodes')." WHERE node='pool' FOR UPDATE") !== 'pool')
            reject('busy', 503);
        $answer = $fn();
        execute('COMMIT');
        return $answer;
    } catch (\Throwable $e) {
        $wpdb->query('ROLLBACK');
        throw $e;
    }
}
function clean() {
    $jobs = table('jobs'); $parts = table('audio');
    $now = time(); $cut = $now - TTL;
    execute("DELETE a FROM $parts a JOIN $jobs j ON a.job=j.id WHERE j.created <= $cut OR (j.state='running' AND j.until_ts <= $now)");
    execute("DELETE FROM $jobs WHERE created <= $cut");
    execute("UPDATE $jobs SET state=IF(attempts>=2,'failed','queued'), brief=IF(attempts>=2,'',brief),
        worker='', lease_hash='', until_ts=0, chunks=0 WHERE state='running' AND until_ts <= $now");
    // Never leave lyrics waiting on a queue for an hour if all peers leave.
    $abandoned = $now - 900;
    execute("UPDATE $jobs SET state='failed', brief='' WHERE state='queued' AND created <= $abandoned");
}
function schedule_cleanup() {
    if (!wp_next_scheduled('opdis_music_expire'))
        wp_schedule_single_event(time()+300, 'opdis_music_expire');
}
function cron_expire() {
    global $wpdb;
    try {
        install();
        locked(function(){ clean(); });
        if ($wpdb->get_var('SELECT 1 FROM '.table('jobs').' LIMIT 1')) schedule_cleanup();
    } catch (\Throwable $e) { schedule_cleanup(); }
}
add_action('opdis_music_expire', __NAMESPACE__.'\cron_expire');

function counts() {
    global $wpdb;
    $nodes = table('nodes'); $jobs = table('jobs'); $now=time(); $fresh=$now-FRESH; $cut=$now-TTL;
    $row = $wpdb->get_row("SELECT COUNT(n.node) AS online, COUNT(j.id) AS busy_count
        FROM $nodes n LEFT JOIN $jobs j ON n.node=j.worker AND j.state='running' AND j.until_ts>$now AND j.created>$cut
        WHERE n.node<>'pool' AND n.seen>$fresh", ARRAY_A);
    $queued=$wpdb->get_var("SELECT COUNT(*) FROM $jobs WHERE created>$cut AND state='queued'");
    if (!$row || $queued===null) reject('busy',503);
    return ['online'=>(int)$row['online'], 'busy'=>(int)$row['busy_count'], 'queued'=>(int)$queued];
}
function valid_hex($v, $length=64) {
    return is_string($v) && strlen($v)===$length && preg_match('/^[0-9a-f]+$/D',$v);
}
function text_field($v,$limit) {
    if (!is_string($v) || strlen($v)>4*$limit || preg_match('/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/',$v) ||
        !preg_match('/\A.{0,'.$limit.'}\z/us',$v)) reject('invalid');
    return trim(str_replace(["\r\n","\r"],"\n",$v));
}
function submit($d) {
    global $wpdb;
    if (($d['consent']??null)!==true || !is_bool($d['instrumental']??null)) reject('invalid');
    $inst=$d['instrumental'];
    $style=text_field($d['style']??null,480); $lyrics=text_field($d['lyrics']??null,2800);
    $secs=$d['seconds']??0; $seed=$d['seed']??0;
    if ($style==='' || $inst!==($lyrics==='') || !in_array($secs,[30,60,90],true) ||
        !is_int($seed) || $seed<1 || $seed>2147483646) reject('invalid');
    $brief=wp_json_encode(['style'=>$style,'lyrics'=>$lyrics,'seconds'=>$secs,'seed'=>$seed,'instrumental'=>$inst]);
    if (!$brief) reject('invalid');
    $jobs=table('jobs'); $now=time();
    $visitor=hash_hmac('sha256',(string)($_SERVER['REMOTE_ADDR']??'local'),wp_salt('auth'));
    clean();
    $c=counts();
    if (!$c['online']) reject('offline',503);
    $usage=$wpdb->get_row($wpdb->prepare("SELECT COUNT(*) AS total,
      SUM(IF(visitor=%s,1,0)) AS recent, SUM(IF(visitor=%s AND state IN ('running','queued'),1,0)) AS active,
      SUM(IF(state IN ('running','queued','done'),1,0)) AS slots FROM $jobs",$visitor,$visitor),ARRAY_A);
    if (!$usage) reject('busy',503);
    if ((int)$usage['active']) reject('active',429);
    if ((int)$usage['recent']>=3) reject('limit',429);
    if ((int)$usage['slots']>=LIMIT || (int)$usage['total']>=120 || $c['queued']>=max(2,$c['online']*2)) reject('full',429);
    $ticket=bin2hex(random_bytes(32));
    execute($wpdb->prepare("INSERT INTO $jobs (id, visitor,state,brief,created,duration) VALUES (%s,%s,'queued',%s,%d,%d)",
        hash('sha256',$ticket),$visitor,$brief,$now,$secs));
    return ['ticket'=>$ticket,'state'=>'queued'];
}
function visitor($action,$d) {
    global $wpdb;
    $ticket=$d['ticket']??null;
    if (!valid_hex($ticket)) reject('invalid');
    $id=hash('sha256',$ticket); $jobs=table('jobs'); $parts=table('audio');
    $cut=time()-TTL;
    $r=$wpdb->get_row($wpdb->prepare("SELECT state,chunks FROM $jobs WHERE id=%s AND created>%d",$id,$cut),ARRAY_A);
    if (!$r) return ['state'=>'expired'];
    if ($action==='cancel') {
        execute($wpdb->prepare("UPDATE $jobs SET state='cancelled', brief='', lease_hash='', worker='', chunks=0, until_ts=0 WHERE id=%s",$id));
        execute($wpdb->prepare("DELETE FROM $parts WHERE job=%s",$id));
        return ['state'=>'cancelled'];
    }
    if ($action==='poll') return ['state'=>$r['state'],'chunks'=>(int)$r['chunks']];
    $idx=$d['index']??null;
    if ($r['state']!=='done' || !is_int($idx) || $idx<0 || $idx>=(int)$r['chunks']) reject('gone',410);
    $b=$wpdb->get_var($wpdb->prepare("SELECT part FROM $parts WHERE job=%s AND seq=%d",$id,$idx));
    if (!$b) reject('gone',410);
    return ['data'=>$b];
}
function header_bytes($b,$duration) {
    if (strlen($b)<44 || substr($b,0,4)!=='RIFF' || substr($b,8,8)!=='WAVEfmt ' ||
        substr($b,16,20)!==pack('VvvVVvv',16,1,2,48000,192000,4,16) || substr($b,36,4)!=='data') reject('audio');
    $n=unpack('V',substr($b,40,4))[1];
    if ($n<4 || $n%4 || $n>192000*$duration || unpack('V',substr($b,4,4))[1]!==$n+36) reject('audio');
    return $n+44;
}
function worker_auth($d) {
    global $wpdb;
    $node=$d['node']??null; $key=$d['key']??null;
    if (!valid_hex($node,16)||!valid_hex($key)||($d['version']??0)!==2) reject('denied',403);
    $auth=$wpdb->get_var($wpdb->prepare('SELECT auth FROM '.table('nodes').' WHERE node=%s',$node));
    if (!$auth || !hash_equals($auth,hash('sha256',$key))) reject('denied',403);
    return $node;
}
function release($node) {
    global $wpdb;
    execute($wpdb->prepare("UPDATE ".table('jobs')." SET until_ts=0 WHERE worker=%s AND state='running'",$node));
    clean();
}
function worker($d) {
    global $wpdb;
    $node=worker_auth($d);
    $action=$d['action']??'';
    $jobs=table('jobs'); $nodes=table('nodes'); $parts=table('audio');
    $now=time(); $until=$now+LEASE; $cut=$now-TTL;
    $ok=['ok'=>true];
    if ($action==='offline') {
        execute($wpdb->prepare("UPDATE $nodes SET seen=0 WHERE node=%s",$node));
        release($node);
        return $ok;
    }
    if ($action==='claim') {
        clean();
        execute($wpdb->prepare("UPDATE $nodes SET seen=%d WHERE node=%s",$now,$node));
        if ($wpdb->get_var($wpdb->prepare("SELECT 1 FROM $jobs WHERE worker=%s AND state='running' LIMIT 1",$node)))
            return ['job'=>null];
        $next=$wpdb->get_row("SELECT id,brief FROM $jobs WHERE state='queued' ORDER BY created,id LIMIT 1",ARRAY_A);
        if (!$next) return ['job'=>null];
        $lease=bin2hex(random_bytes(32));
        $payload=json_decode($next['brief'],true);
        if (!is_array($payload)) reject('invalid');
        $changed=execute($wpdb->prepare("UPDATE $jobs SET worker=%s, state='running', attempts=attempts+1, lease_hash=%s,until_ts=%d WHERE id=%s AND state='queued'",
          $node,hash('sha256',$lease),$until,$next['id']));
        if (!$changed) reject('retry',409);
        $payload['lease']=$lease;
        return ['job'=>$payload];
    }
    $lease=$d['lease']??'';
    if (!valid_hex($lease)) reject('retry',409);
    $r=$wpdb->get_row($wpdb->prepare("SELECT id,duration FROM $jobs WHERE state='running' AND worker=%s AND lease_hash=%s AND until_ts>%d AND created>%d",
        $node,hash('sha256',$lease),$now,$cut),ARRAY_A);
    if (!$r) reject('retry',409);
    $id=$r['id']; $duration=(int)$r['duration'];
    execute($wpdb->prepare("UPDATE $nodes SET seen=%d WHERE node=%s",$now,$node));
    if ($action==='pulse') {
        execute($wpdb->prepare("UPDATE $jobs SET until_ts=%d WHERE id=%s",$until,$id));
        return $ok;
    }
    if ($action==='fail') {
        execute($wpdb->prepare("UPDATE $jobs SET state='failed',brief='',worker='',lease_hash='',until_ts=0 WHERE id=%s",$id));
        execute($wpdb->prepare("DELETE FROM $parts WHERE job=%s",$id));
        return $ok;
    }
    if ($action==='part') {
        $n=$d['index']??null; $data=$d['data']??null;
        if (!is_int($n)||$n<0||$n*PART>=($duration*192000+44)||!is_string($data)||strlen($data)>262144) reject('audio');
        $bytes=base64_decode($data,true);
        if (!$bytes||base64_encode($bytes)!==$data||strlen($bytes)>PART||strlen($bytes)%4) reject('audio');
        if ($n===0) header_bytes($bytes,$duration);
        execute($wpdb->prepare("REPLACE INTO $parts (job,seq,part) VALUES (%s,%d,%s)",$id,$n,$data));
        return $ok;
    }
    if ($action!=='finish') reject('invalid');
    $count=$d['chunks']??0;
    if (!is_int($count)||$count<1||$count>ceil(($duration*192000+44)/PART)) reject('audio');
    $header=$wpdb->get_var($wpdb->prepare("SELECT LEFT(part,64) FROM $parts WHERE job=%s AND seq=0",$id));
    $bytes=header_bytes(base64_decode((string)$header,true),$duration);
    $rows=$wpdb->get_results($wpdb->prepare("SELECT seq,LENGTH(part) AS n,RIGHT(part,2) AS tail FROM $parts WHERE job=%s ORDER BY seq",$id),ARRAY_A);
    if ($count!==count($rows)||$count!==(int)ceil($bytes/PART)) reject('audio');
    foreach ($rows as $i=>$row) {
        $len=intdiv((int)$row['n'],4)*3-substr_count($row['tail'],'=');
        if ((int)$row['seq']!==$i || $len!==min(PART,$bytes-PART*$i)) reject('audio');
    }
    execute($wpdb->prepare("UPDATE $jobs SET state='done',brief='',worker='',lease_hash='',until_ts=0,chunks=%d WHERE id=%s",$count,$id));
    return $ok;
}

function dispatch($action,$request) {
    global $wpdb;
    $silent=$wpdb->suppress_errors(true);
    $status=200;
    try {
        $body=$request->get_body();
        $origin=$request->get_header('origin');
        $site=wp_parse_url(home_url('/'));
        $expected=$site['scheme'].'://'.$site['host'].(isset($site['port'])?':'.$site['port']:'');
        if ($origin && strcasecmp($expected,$origin)!==0) reject('denied',403);
        if (!$request->is_json_content_type() || strlen($body)>($action==='worker'?360000:28000)) reject('invalid');
        $d=json_decode($body,true,8);
        if (!is_array($d)) reject('invalid');
        install();
        if ($action==='status') $result=counts();
        elseif ($action==='worker') {
            worker_auth($d);
            $result=locked(function() use ($d){ return worker($d); });
        } elseif ($action==='submit') {
            $result=locked(function() use ($d){ return submit($d); });
            schedule_cleanup();
        } elseif ($action==='cancel') {
            $result=locked(function() use ($d){ return visitor('cancel',$d); });
        } else $result=visitor($action,$d);
    } catch (PoolFault $e) {
        $result=['error'=>$e->getMessage()]; $status=$e->getCode();
    } catch (\Throwable $e) { $result=['error'=>'busy']; $status=503; }
    finally { $wpdb->suppress_errors($silent); }
    return new \WP_REST_Response($result,$status,['Cache-Control'=>'private, no-store, max-age=0','X-Robots-Tag'=>'noindex']);
}
add_action('rest_api_init',function(){
    foreach (['status','submit','poll','cancel','chunk','worker'] as $action) {
        register_rest_route('opdis-music/v1','/'.$action,[
            'methods'=>'POST',
            // Access is by a one-job ticket or a revocable node secret in the JSON body.
            'permission_callback'=>'__return_true',
            'callback'=>function($request) use ($action){return dispatch($action,$request);}
        ]);
    }
});

add_action('admin_menu',function(){
    add_management_page('OPDIS Music','OPDIS Music','manage_options','opdis-music',__NAMESPACE__.'\admin');
});
function admin() {
    if (!current_user_can('manage_options')) wp_die('Access denied.');
    global $wpdb;
    $nodes=table('nodes'); $token='';
    echo '<div class="wrap"><h1>OPDIS Music</h1>';
    try {
        install();
        if ($_SERVER['REQUEST_METHOD']==='POST') {
            check_admin_referer('opdis-music-admin');
            $issue=$_POST['issue']??'';
            $remove=$_POST['remove']??'';
            if ($issue==='yes') {
                $node=bin2hex(random_bytes(8)); $secret=bin2hex(random_bytes(32));
                execute($wpdb->prepare("INSERT INTO $nodes (node,auth,seen,created) VALUES (%s,%s,0,%d)",
                   $node,hash('sha256',$secret),time()));
                $token=$node.'.'.$secret;
            } elseif (valid_hex($remove,16)) {
                locked(function() use ($remove,$wpdb,$nodes){
                    release($remove);
                    execute($wpdb->prepare("DELETE FROM $nodes WHERE node=%s",$remove));
                });
                echo '<div class="notice notice-success"><p>Node access revoked.</p></div>';
            }
        }
        $c=counts();
        $rows=$wpdb->get_results("SELECT node,seen FROM $nodes WHERE node<>'pool' ORDER BY created DESC",ARRAY_A);
    } catch (\Throwable $e) {echo '<p>Music pool temporarily unavailable.</p></div>';return;}
    echo '<p>Online nodes <strong>'.(int)$c['online'].'</strong> &nbsp; Rendering <strong>'.(int)$c['busy'].'</strong> &nbsp; Waiting <strong>'.(int)$c['queued'].'</strong></p>';
    echo '<p>Music is free. Each trusted operator can see the style and lyrics they render. Pair only machines you trust. Idle nodes stop appearing online within a minute.</p>';
    echo '<p><a href="https://github.com/Haselton/Opdis-/tree/main/music-worker" target="_blank" rel="noopener noreferrer">Node setup guide</a></p>';
    if ($token) {
        echo '<div class="notice notice-warning"><p>Save the pairing token privately now. It is shown only once. Never paste it in chat or a public file.</p><p><input style="width:100%" type="text" readonly autocomplete="off" aria-label="Pairing token" value="'.esc_attr($token).'"></p></div>';
    }
    echo '<form method="post">';
    wp_nonce_field('opdis-music-admin');
    echo '<button class="button button-primary" name="issue" value="yes">Pair a trusted node</button></form>';
    echo '<h2>Paired nodes</h2>';
    if (!$rows) echo '<p>No nodes paired.</p>';
    foreach ($rows as $row) {
        echo '<form method="post" style="margin-bottom:12px">';
        wp_nonce_field('opdis-music-admin','_wpnonce',false);
        echo '<code>'.esc_html($row['node']).'</code> &nbsp; '.($row['seen']>time()-FRESH?'Online':'Offline').' &nbsp; ';
        echo '<button name="remove" class="button" value="'.esc_attr($row['node']).'">Revoke access</button></form>';
    }
    echo '</div>';
}
