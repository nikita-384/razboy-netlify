"""Integration test against a deployed RAZBOY PHP endpoint; artificial test data."""
import argparse, json, urllib.request, urllib.error
p=argparse.ArgumentParser()
p.add_argument('url')
p.add_argument('--confirm-test',action='store_true',required=True)
a=p.parse_args()
base=a.url.rstrip('/')
if not base.startswith('https://'): p.error('HTTPS required')
def request(action,token='',body=None,code='',status=200):
    url=base+'/api/'+action+('?code='+code if code else '')
    headers={'Accept':'application/json'}
    if token: headers['X-Razboy-Token']=token
    if body is not None: headers.update({'Content-Type':'application/json','Origin':base})
    req=urllib.request.Request(url,headers=headers,data=None if body is None else json.dumps(body).encode())
    try: resp=urllib.request.urlopen(req,timeout=20)
    except urllib.error.HTTPError as e: resp=e
    with resp: 
        actual=resp.status; result=json.load(resp)
    assert actual==status, (action,actual,result)
    return result
assert request('health')['ok'] is True
proof={'distance':10,'accuracy':5,'age':0,'east':10,'north':0}
r=request('create',body={'lat':53.37596,'lng':51.3452,'radius':150,'duration':15,'confirm':True,'title':'TEST – disposable'})
code,host=r['code'],r['token']
def post(action,token='',status=200,**body):
    return request(action,token,{'code':code,**body},status=status)
try:
    post('join',status=403,confirm=True,geoConsent=True,presence={**proof,'distance':1000})
    guest=post('join',confirm=True,geoConsent=True,presence=proof)['token']
    post('start',host,status=400,geoConsent=True,presence=proof)
    for t in (host,guest): post('ready',t,ready=True,geoConsent=True,presence=proof)
    assert post('start',host,geoConsent=True,presence=proof)['room']['phase']=='playing'
    keys=[post('position-enable',t,geoConsent=True)['liveKey'] for t in (host,guest)]
    for t,k in zip((host,guest),keys): post('position',t,geoConsent=True,presence=proof,liveKey=k)
    assert sum('position' in x for x in request('state',host,code=code)['players'])==2
    assert not any('position' in x for x in request('state',code=code)['players'])
    post('position-stop',guest)
    assert sum('position' in x for x in request('state',host,code=code)['players'])==1
    post('position',guest,status=403,geoConsent=True,presence=proof,liveKey=keys[1])
    print('PASS: health, outside-zone rejection, readiness, round, opt-in, live markers, guest privacy, stop and revoked key')
finally: 
    post('leave',host)
