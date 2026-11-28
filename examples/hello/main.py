"""Smoke test for pyx2exe. Convert as a GUI app with package: customtkinter"""
import sys
import customtkinter as ctk

app = ctk.CTk()
app.title("Built in the browser")
app.geometry("420x220")
ctk.CTkLabel(app, text=f"Hello from Python {sys.version.split()[0]}", font=("Segoe UI", 20)).pack(pady=40)
ctk.CTkButton(app, text="Close", command=app.destroy).pack()
app.mainloop()
