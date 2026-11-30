package main

import (
	"bytes"
	"encoding/json"
	"fmt"
	"log"
	"net/http"
	"os"
)

func sendWhatsAppText(to, body string) error {
	phoneID := os.Getenv("WA_PHONE_NUMBER_ID")
	token := os.Getenv("WA_ACCESS_TOKEN")
	url := "https://graph.facebook.com/v27.0/" + phoneID + "/messages"

	payload := map[string]any{
		"messaging_product": "whatsapp",
		"to":                to,
		"type":              "text",
		"text": map[string]any{
			"body": body,
		},
	}
	data, err := json.Marshal(payload)
	if err != nil {
		return err
	}
	req, err := http.NewRequest("POST", url, bytes.NewReader(data))
	if err != nil {
		return err
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Authorization", "Bearer "+token)

	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return fmt.Errorf("graph API: %s", to)
	}
	log.Printf("WA terkirim ke %s", to)
	return nil
}
