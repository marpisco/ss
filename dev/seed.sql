-- Visual-review seed data for the local run. Owner = the dev issuer's user. Password of Prot001.png, Sec004.jpg and the pw link: dev-pass
DELETE FROM files; DELETE FROM links; DELETE FROM upload_tokens;
-- last_viewed_at: NULL is a file never viewed since the column existed (shown as — and sorted last).
INSERT INTO files (name, owner_id, original_name, type, size, private, status, views, created_at, password_hash, max_views, last_viewed_at) VALUES
 ('Wide01.png','usr_01ARZ3NDEKTSV4RRFFQ69G5FAV','Screenshot 2026-12-19 101500.png','image/png',4776,0,'ready',9,1797675300000,NULL,NULL,1797690000000),
 ('Fjwdsg.png','usr_01ARZ3NDEKTSV4RRFFQ69G5FAV','Screenshot 2026-12-18 214500.png','image/png',54805,0,'ready',12,1797552000000,NULL,NULL,1797640000000),
 ('Sec004.jpg','usr_01ARZ3NDEKTSV4RRFFQ69G5FAV','holiday, family only.jpg','image/jpeg',10499,1,'ready',4,1797530000000,'$argon2id$v=19$m=65536,t=3,p=4$zrvD9nv0DV2ZqEEpMRzN9g$nabTKKL9e7yH12JhZ8e2ZY0l/iTJF2wBF1h7LCIe+/M',NULL,1797600000000),
 ('Tall02.png','usr_01ARZ3NDEKTSV4RRFFQ69G5FAV','IMG_20261217_phone.png','image/png',6877,0,'ready',0,1797500000000,NULL,NULL,NULL),
 ('Vid123.webm','usr_01ARZ3NDEKTSV4RRFFQ69G5FAV','screen recording.webm','video/webm',41468,0,'ready',3,1797465600000,NULL,NULL,1797470000000),
 ('Pho003.jpg','usr_01ARZ3NDEKTSV4RRFFQ69G5FAV','sunset.jpg','image/jpeg',10499,0,'ready',27,1797420000000,NULL,NULL,1797680000000),
 ('Aud456.mp3','usr_01ARZ3NDEKTSV4RRFFQ69G5FAV','voice memo.mp3','audio/mpeg',18407,0,'ready',1,1797379200000,NULL,NULL,NULL),
 ('Txt789.txt','usr_01ARZ3NDEKTSV4RRFFQ69G5FAV','notes.txt','text/plain; charset=utf-8',73,0,'ready',7,1797292800000,NULL,NULL,1797300000000),
 ('Big000.zip','usr_01ARZ3NDEKTSV4RRFFQ69G5FAV','backup.zip','application/zip',4096,0,'ready',0,1797206400000,NULL,NULL,NULL),
 ('Prot001.png','usr_01ARZ3NDEKTSV4RRFFQ69G5FAV','private screenshot.png','image/png',54805,1,'ready',2,1797120000000,'$argon2id$v=19$m=65536,t=3,p=4$zrvD9nv0DV2ZqEEpMRzN9g$nabTKKL9e7yH12JhZ8e2ZY0l/iTJF2wBF1h7LCIe+/M',NULL,1797200000000),
 ('Lim002.png','usr_01ARZ3NDEKTSV4RRFFQ69G5FAV','limited share.png','image/png',54805,1,'ready',1,1797033600000,NULL,3,NULL);
INSERT INTO links (code, vanity, destination, owner_id, private, enabled, views, created_at, password_hash, max_views) VALUES
 ('abc123','docs','https://developers.cloudflare.com/workers/','usr_01ARZ3NDEKTSV4RRFFQ69G5FAV',0,1,21,1797465600000,NULL,NULL),
 ('def456',NULL,'https://github.com/marpisco/ss','usr_01ARZ3NDEKTSV4RRFFQ69G5FAV',0,1,4,1797379200000,NULL,NULL),
 ('pw7890','private','https://example.com/private-page','usr_01ARZ3NDEKTSV4RRFFQ69G5FAV',1,1,0,1797292800000,'$argon2id$v=19$m=65536,t=3,p=4$zrvD9nv0DV2ZqEEpMRzN9g$nabTKKL9e7yH12JhZ8e2ZY0l/iTJF2wBF1h7LCIe+/M',NULL);
INSERT INTO upload_tokens (id, owner_id, label, token_hash, created_at, last_used_at) VALUES
 ('devtok1','usr_01ARZ3NDEKTSV4RRFFQ69G5FAV','laptop sharex','9a1fefdeff30415ba5de16d23a4ccb13731f64fbe027ce67e37827d6c4ac9670',1796774400000,1797634800000);
