package com.madhavshivom.erp;

import android.Manifest;
import android.app.Activity;
import android.app.PendingIntent;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.os.Build;
import android.telephony.SmsManager;
import android.telephony.SubscriptionInfo;
import android.telephony.SubscriptionManager;
import android.util.Log;

import androidx.core.content.ContextCompat;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicBoolean;

public final class SmsGatewayHelper {

    private static final String TAG = "ERP_SMS_GATEWAY";
    private static final String PREFS_NAME = "ERP_PREFS";
    private static final String BASE_ORIGIN = "https://madhav.drshyam.online";

    public static final String KEY_ENABLED = "sms_gateway_enabled";
    public static final String KEY_COMPANY = "sms_gateway_company";
    public static final String KEY_PHONE = "sms_gateway_phone";

    private static final ExecutorService EXECUTOR = Executors.newSingleThreadExecutor();
    private static final AtomicBoolean IS_RUNNING = new AtomicBoolean(false);

    private SmsGatewayHelper() {}

    public static boolean hasSmsPermission(Context context) {
        return ContextCompat.checkSelfPermission(context, Manifest.permission.SEND_SMS)
                == PackageManager.PERMISSION_GRANTED;
    }

    public static void saveConfig(Context context, boolean enabled, String company, String phone) {
        SharedPreferences prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
        prefs.edit()
                .putBoolean(KEY_ENABLED, enabled)
                .putString(KEY_COMPANY, company != null ? company : "MADHAV")
                .putString(KEY_PHONE, phone != null ? phone : "9309543825")
                .apply();
    }

    public static String getConfigJson(Context context) {
        SharedPreferences prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
        JSONObject obj = new JSONObject();
        try {
            obj.put("enabled", prefs.getBoolean(KEY_ENABLED, false));
            obj.put("company", prefs.getString(KEY_COMPANY, "MADHAV"));
            obj.put("phone", prefs.getString(KEY_PHONE, "9309543825"));
            obj.put("hasPermission", hasSmsPermission(context));
        } catch (Exception ignored) {
        }
        return obj.toString();
    }

    public static void processPendingAsync(Context context) {
        final Context appCtx = context.getApplicationContext();
        EXECUTOR.execute(() -> processPendingSync(appCtx));
    }

    private static void processPendingSync(Context context) {
        if (!IS_RUNNING.compareAndSet(false, true)) {
            return;
        }
        try {
            SharedPreferences prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
            boolean enabled = prefs.getBoolean(KEY_ENABLED, false);
            if (!enabled) return;
            if (!hasSmsPermission(context)) {
                Log.w(TAG, "SEND_SMS permission not granted");
                return;
            }
            String token = prefs.getString("auth_token", "");
            if (token == null || token.trim().isEmpty()) {
                Log.w(TAG, "No auth_token found for SMS gateway polling");
                return;
            }

            String company = prefs.getString(KEY_COMPANY, "MADHAV");
            String phone = prefs.getString(KEY_PHONE, "9309543825");

            String endpoint = BASE_ORIGIN + "/api/sms/gateway/pending?co=" + android.net.Uri.encode(company) + "&phone=" + android.net.Uri.encode(phone);
            String responseBody = httpGet(endpoint, token);
            if (responseBody == null) return;

            JSONObject json = new JSONObject(responseBody);
            if (!json.optBoolean("ok", false)) return;

            JSONArray items = json.optJSONArray("items");
            if (items == null || items.length() == 0) return;

            for (int i = 0; i < items.length(); i++) {
                JSONObject item = items.optJSONObject(i);
                if (item == null) continue;
                String id = item.optString("id", "");
                String itemCo = item.optString("company", company);
                String mobile = item.optString("mobile", "");
                String message = item.optString("message", "");
                if (id.isEmpty() || mobile.isEmpty() || message.isEmpty()) continue;

                sendSingleSmsWithResult(context, token, id, itemCo, phone, mobile, message);
            }
        } catch (Exception e) {
            Log.e(TAG, "processPendingSync failed", e);
        } finally {
            IS_RUNNING.set(false);
        }
    }

    private static void sendSingleSmsWithResult(
            Context context,
            String token,
            String id,
            String company,
            String gatewayPhone,
            String mobile,
            String message
    ) {
        final String action = "com.madhavshivom.erp.SMS_SENT_" + id;
        BroadcastReceiver receiver = new BroadcastReceiver() {
            @Override
            public void onReceive(Context ctx, Intent intent) {
                try {
                    ctx.unregisterReceiver(this);
                } catch (Exception ignored) {
                }
                int code = getResultCode();
                boolean ok = (code == Activity.RESULT_OK);
                boolean isNetworkError = (code == SmsManager.RESULT_ERROR_NO_SERVICE
                        || code == SmsManager.RESULT_ERROR_RADIO_OFF);
                String errMsg = ok ? null : (isNetworkError ? "No mobile network" : "SMS error code " + code);
                EXECUTOR.execute(() -> reportDelivery(token, id, company, ok, gatewayPhone, errMsg, isNetworkError));
            }
        };

        try {
            IntentFilter filter = new IntentFilter(action);
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                context.registerReceiver(receiver, filter, Context.RECEIVER_NOT_EXPORTED);
            } else {
                context.registerReceiver(receiver, filter);
            }

            PendingIntent sentIntent = PendingIntent.getBroadcast(
                    context,
                    id.hashCode(),
                    new Intent(action).setPackage(context.getPackageName()),
                    PendingIntent.FLAG_ONE_SHOT | PendingIntent.FLAG_IMMUTABLE
            );

            SmsManager smsManager = resolveSmsManagerForPhone(context, gatewayPhone);
            ArrayList<String> parts = smsManager.divideMessage(message);
            if (parts.size() <= 1) {
                smsManager.sendTextMessage(mobile, null, message, sentIntent, null);
            } else {
                ArrayList<PendingIntent> sentIntents = new ArrayList<>();
                for (int j = 0; j < parts.size(); j++) {
                    sentIntents.add(j == 0 ? sentIntent : null);
                }
                smsManager.sendMultipartTextMessage(mobile, null, parts, sentIntents, null);
            }
        } catch (Exception e) {
            try {
                context.unregisterReceiver(receiver);
            } catch (Exception ignored) {
            }
            reportDelivery(token, id, company, false, gatewayPhone, e.getMessage(), false);
        }
    }

    @SuppressWarnings("MissingPermission")
    private static SmsManager resolveSmsManagerForPhone(Context context, String gatewayPhone) {
        try {
            SubscriptionManager subMgr = (SubscriptionManager) context.getSystemService(Context.TELEPHONY_SUBSCRIPTION_SERVICE);
            if (subMgr != null) {
                List<SubscriptionInfo> list = subMgr.getActiveSubscriptionInfoList();
                if (list != null && !list.isEmpty()) {
                    String target10 = gatewayPhone != null ? gatewayPhone.replaceAll("\\D", "") : "";
                    if (target10.length() > 10) target10 = target10.substring(target10.length() - 10);
                    SubscriptionInfo chosen = null;
                    for (SubscriptionInfo info : list) {
                        String num = info.getNumber();
                        if (num != null) {
                            String digits = num.replaceAll("\\D", "");
                            if (digits.length() > 10) digits = digits.substring(digits.length() - 10);
                            if (!target10.isEmpty() && target10.equals(digits)) {
                                chosen = info;
                                break;
                            }
                        }
                    }
                    if (chosen == null) {
                        int defaultSubId = SubscriptionManager.getDefaultSmsSubscriptionId();
                        for (SubscriptionInfo info : list) {
                            if (info.getSubscriptionId() == defaultSubId) {
                                chosen = info;
                                break;
                            }
                        }
                    }
                    if (chosen == null) {
                        chosen = list.get(0);
                    }
                    int subId = chosen.getSubscriptionId();
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                        SmsManager mgr = context.getSystemService(SmsManager.class);
                        if (mgr != null) return mgr.createForSubscriptionId(subId);
                    }
                    return SmsManager.getSmsManagerForSubscriptionId(subId);
                }
            }
        } catch (Exception e) {
            Log.w(TAG, "resolveSmsManagerForPhone fallback to default: " + e.getMessage());
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            SmsManager mgr = context.getSystemService(SmsManager.class);
            if (mgr != null) return mgr;
        }
        return SmsManager.getDefault();
    }

    private static void reportDelivery(
            String token,
            String id,
            String company,
            boolean ok,
            String gatewayPhone,
            String errorMsg,
            boolean isNetworkError
    ) {
        try {
            JSONObject payload = new JSONObject();
            payload.put("id", id);
            payload.put("company", company);
            payload.put("ok", ok);
            payload.put("gatewayPhone", gatewayPhone);
            if (errorMsg != null) payload.put("error", errorMsg);
            payload.put("isNetworkError", isNetworkError);
            httpPost(BASE_ORIGIN + "/api/sms/gateway/report?co=" + company, token, payload.toString());
        } catch (Exception e) {
            Log.e(TAG, "reportDelivery failed", e);
        }
    }

    private static String httpGet(String urlStr, String token) {
        HttpURLConnection conn = null;
        try {
            conn = (HttpURLConnection) new URL(urlStr).openConnection();
            conn.setRequestMethod("GET");
            conn.setConnectTimeout(10000);
            conn.setReadTimeout(10000);
            conn.setRequestProperty("Authorization", "Bearer " + token);
            if (conn.getResponseCode() != 200) return null;
            BufferedReader reader = new BufferedReader(
                    new InputStreamReader(conn.getInputStream(), StandardCharsets.UTF_8));
            StringBuilder sb = new StringBuilder();
            String line;
            while ((line = reader.readLine()) != null) sb.append(line);
            reader.close();
            return sb.toString();
        } catch (Exception e) {
            Log.w(TAG, "httpGet error: " + e.getMessage());
            return null;
        } finally {
            if (conn != null) conn.disconnect();
        }
    }

    private static void httpPost(String urlStr, String token, String jsonBody) {
        HttpURLConnection conn = null;
        try {
            conn = (HttpURLConnection) new URL(urlStr).openConnection();
            conn.setRequestMethod("POST");
            conn.setConnectTimeout(10000);
            conn.setReadTimeout(10000);
            conn.setDoOutput(true);
            conn.setRequestProperty("Authorization", "Bearer " + token);
            conn.setRequestProperty("Content-Type", "application/json");
            byte[] bytes = jsonBody.getBytes(StandardCharsets.UTF_8);
            try (OutputStream os = conn.getOutputStream()) {
                os.write(bytes);
            }
            conn.getResponseCode();
        } catch (Exception e) {
            Log.w(TAG, "httpPost error: " + e.getMessage());
        } finally {
            if (conn != null) conn.disconnect();
        }
    }
}
